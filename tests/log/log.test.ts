import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { createEnv } from '../../src/env/index.ts'
import { frameworkConfig, type LogConfig } from '../../src/config/index.ts'
import { Container } from '../../src/container/index.ts'
import { context, contextKey, openScope } from '../../src/scope/index.ts'
import { TestClock } from '../../src/time/index.ts'
import { type LogChannel, type LogRecord, LogManager, log, logFields } from '../../src/log/index.ts'

function logConfig(values: Record<string, string> = {}): LogConfig {
    return frameworkConfig(createEnv(values)).config.log
}

const folders: string[] = []

after(() => {
    for (const folder of folders) rmSync(folder, { recursive: true, force: true })
})

/** A new folder in the temporary directory, removed when the tests end. */
function temporaryFolder(prefix: string): string {
    const folder = mkdtempSync(join(tmpdir(), prefix))
    folders.push(folder)
    return folder
}

class Memory implements LogChannel {
    readonly lines: string[] = []
    readonly records: LogRecord[] = []
    write(record: LogRecord, formatted: string) {
        this.records.push(record)
        this.lines.push(formatted)
    }
}

function setup(values: Record<string, string> = {}) {
    const memory = new Memory()
    const clock = new TestClock()
    clock.freeze(Temporal.Instant.from('2026-12-04T10:15:30.123Z'))
    const manager = new LogManager({
        config: logConfig({ LOG_CHANNEL: 'memory', ...values }),
        basePath: temporaryFolder('mimar-log-'),
        clock,
        custom: new Map([['memory', () => memory]]),
        colors: false,
    })
    const container = new Container()
    container.instance(LogManager, manager)
    const app = { environment: 'testing', clock, timeZone: 'UTC', resolve: container.resolve.bind(container), report: () => {} }
    return { memory, manager, app, clock }
}

describe('log', () => {
    test('JSON lines carry the message, the context and the scope fields', () => {
        const { memory, app } = setup()
        const team = contextKey<number>('team')
        openScope(app, 'request', { slots: [logFields.entry({ request: { id: 'r1', method: 'GET', path: '/posts' } })] }).run(() => {
            context.set(team, 7)
            log.info('Order placed', { orderId: 42, total: 1999 })
        })
        assert.deepEqual(JSON.parse(memory.lines[0]!), {
            time: '2026-12-04T10:15:30.123Z',
            level: 'info',
            message: 'Order placed',
            context: { orderId: 42, total: 1999 },
            request: { id: 'r1', method: 'GET', path: '/posts' },
            extra: { team: 7 },
        })
    })

    test('scope fields follow the kind of unit of work', () => {
        const { memory, app } = setup()
        openScope(app, 'job', { slots: [logFields.entry({ job: { name: 'send-receipt', attempt: 2 } })] }).run(() => log.info('ran'))
        openScope(app, 'command', { slots: [logFields.entry({ command: { name: 'migrate' } })] }).run(() => log.info('ran'))
        assert.deepEqual(JSON.parse(memory.lines[0]!).job, { name: 'send-receipt', attempt: 2 })
        assert.deepEqual(JSON.parse(memory.lines[1]!).command, { name: 'migrate' })
    })

    test('secrets are redacted at any depth; hidden context values are never written', () => {
        const { memory, app } = setup({ LOG_REDACT: 'cardNumber' })
        const token = contextKey<string>('apiToken')
        openScope(app, 'request').run(() => {
            context.setHidden(token, 'tok_secret')
            log.info('Signed in', {
                user: { email: 'a@b.test', password: 'hunter2', nested: [{ Authorization: 'Bearer x' }] },
                cardNumber: '4242',
            })
        })
        const line = memory.lines[0]!
        assert.doesNotMatch(line, /hunter2|Bearer x|4242|tok_secret/)
        assert.deepEqual(JSON.parse(line).context, {
            user: { email: 'a@b.test', password: '[redacted]', nested: [{ Authorization: '[redacted]' }] },
            cardNumber: '[redacted]',
        })
    })

    test('errors are written with code, status, context, stack and cause chain', () => {
        const { memory, app } = setup()
        const cause = new Error('connection refused')
        const error = Object.assign(new Error('Charge failed', { cause }), { code: 'E_CHARGE', status: 502, context: { orderId: 1 } })
        openScope(app, 'request').run(() => log.error('Charge failed', { error }))
        const written = JSON.parse(memory.lines[0]!).context.error
        assert.equal(written.code, 'E_CHARGE')
        assert.equal(written.status, 502)
        assert.deepEqual(written.context, { orderId: 1 })
        assert.equal(written.cause.message, 'connection refused')
        assert.match(written.stack, /Error: Charge failed/)
    })

    test('the text format is aligned and readable', () => {
        const { memory, app } = setup({ LOG_FORMAT: 'text' })
        openScope(app, 'request', { slots: [logFields.entry({ request: { method: 'GET', path: '/posts' } })] }).run(() =>
            log.warning('Slow query', { ms: 1200, sql: 'select * from posts' }),
        )
        assert.equal(
            memory.lines[0],
            '2026-12-04 10:15:30.123 WARNING  Slow query  ms=1200 sql="select * from posts"  [request={"method":"GET","path":"/posts"}]\n',
        )
    })

    test('levels: the global level and a channel level', () => {
        const { memory, app } = setup({ LOG_LEVEL: 'warning' })
        openScope(app, 'request').run(() => {
            log.info('dropped')
            log.error('kept')
        })
        assert.deepEqual(
            memory.records.map((record) => record.message),
            ['kept'],
        )
        const second = setup({ LOG_LEVEL: 'debug', LOG_MEMORY_LEVEL: 'error' })
        openScope(second.app, 'request').run(() => {
            log.warning('dropped')
            log.critical('kept')
        })
        assert.deepEqual(
            second.memory.records.map((record) => record.message),
            ['kept'],
        )
    })

    test('log.channel writes to one channel only', () => {
        const { memory, app } = setup({ LOG_CHANNEL: 'null' })
        openScope(app, 'request').run(() => {
            log.info('to null')
            log.channel('memory').info('to memory')
        })
        assert.deepEqual(
            memory.records.map((record) => record.message),
            ['to memory'],
        )
    })

    test('an unknown channel is a startup problem and a clear error', () => {
        const { manager } = setup({ LOG_CHANNEL: 'memory,papertrail' })
        assert.deepEqual(manager.problems(), [
            'LOG_CHANNEL names the channel "papertrail", which is not registered. The channels are: stderr, stdout, daily, null and memory.',
        ])
        assert.throws(() => manager.write('info', 'x', {}, ['papertrail']), { code: 'E_UNKNOWN_LOG_CHANNEL' })
    })

    test('log.fake() captures records for this application only', () => {
        const { memory, app } = setup()
        const other = setup()
        openScope(app, 'test').run(() => {
            const fake = log.fake()
            log.info('Order placed', { orderId: 1 })
            fake.assertLogged('info', 'Order placed')
            fake.assertLogged('info', (record) => record.context.orderId === 1)
            fake.assertNotLogged('error', /Order/)
            assert.throws(
                () => fake.assertLogged('error', 'Order placed'),
                /Expected a error record matching Order placed\. Logged: info: Order placed\./,
            )
        })
        openScope(other.app, 'test').run(() => log.info('real'))
        assert.equal(memory.lines.length, 0)
        assert.equal(other.memory.lines.length, 1)
    })

    test('daily files rotate with the application clock and old ones are removed', async () => {
        const clock = new TestClock()
        clock.freeze(Temporal.Instant.from('2026-12-01T12:00:00Z'))
        const basePath = temporaryFolder('mimar-daily-')
        const manager = new LogManager({ config: logConfig({ LOG_CHANNEL: 'daily', LOG_DAILY_DAYS: '2' }), basePath, clock, colors: false })
        manager.write('info', 'first day')
        clock.travel('1d')
        manager.write('info', 'second day')
        clock.travel('1d')
        manager.write('info', 'third day')
        await manager.close()
        const directory = join(basePath, 'storage', 'logs')
        assert.equal(existsSync(join(directory, 'mimar-2026-12-01.log')), false)
        assert.match(readFileSync(join(directory, 'mimar-2026-12-02.log'), 'utf8'), /second day/)
        assert.match(readFileSync(join(directory, 'mimar-2026-12-03.log'), 'utf8'), /third day/)
    })

    test('no line is lost when the process dies right after writing', () => {
        // The script imports by file URL: on Windows an absolute path such as D:\… is not a module specifier.
        const directory = temporaryFolder('mimar-crash-')
        const script = join(directory, 'crash.ts')
        writeFileSync(
            script,
            `import { LogManager } from ${JSON.stringify(pathToFileURL(join(import.meta.dirname, '..', '..', 'src', 'log', 'index.ts')).href)}
import { frameworkConfig } from ${JSON.stringify(pathToFileURL(join(import.meta.dirname, '..', '..', 'src', 'config', 'index.ts')).href)}
import { createEnv } from ${JSON.stringify(pathToFileURL(join(import.meta.dirname, '..', '..', 'src', 'env', 'index.ts')).href)}
import { systemClock } from ${JSON.stringify(pathToFileURL(join(import.meta.dirname, '..', '..', 'src', 'support', 'index.ts')).href)}
const manager = new LogManager({ config: frameworkConfig(createEnv({})).config.log, basePath: '.', clock: systemClock, colors: false })
manager.write('error', 'written before the crash')
throw new Error('boom')
`,
        )
        const result = spawnSync(process.execPath, [script], { encoding: 'utf8' })
        assert.notEqual(result.status, 0)
        assert.match(result.stderr, /"message":"written before the crash"/)
    })
})
