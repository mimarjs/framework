// Every tracing channel the framework publishes on, from one table: what makes the framework publish on it, what the
// start event carries, how a failure shows (an error event, or the outcome the settled event records), and the span
// the tracer makes of it. A channel the tracer follows without a row here fails the first test.
import assert from 'node:assert/strict'
import diagnostics from 'node:diagnostics_channel'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { Application, defineProvider } from 'mimarjs'
import { broadcast } from 'mimarjs/broadcast'
import { cache, MemoryCacheStore } from 'mimarjs/cache'
import { defineCommand } from 'mimarjs/console'
import { db, sql } from 'mimarjs/db'
import { channel } from 'mimarjs/events'
import { http } from 'mimarjs/http-client'
import { inertia } from 'mimarjs/inertia'
import { defineMail, mail, mailLayout } from 'mimarjs/mail'
import { defineNotification, notify } from 'mimarjs/notification'
import { defineJob } from 'mimarjs/queue'
import { defineSchedule } from 'mimarjs/schedule'
import { MemoryDisk, storage } from 'mimarjs/storage'
import { createTestApp, type TestApplication } from 'mimarjs/testing'
import { type ReadableSpan, Tracer, tracing } from 'mimarjs/tracing'
import { html } from 'mimarjs/view'
import { defineWorkflow, PermanentFailure } from 'mimarjs/workflow'
import web from '../fixtures/app/routes/web.ts'
import { inertiaApp } from '../inertia/app.ts'

type Kind = 'start' | 'end' | 'asyncStart' | 'asyncEnd' | 'error'
const kinds: readonly Kind[] = ['start', 'end', 'asyncStart', 'asyncEnd', 'error']

/** What each channel published, in order, each event as it was then. */
const published = new Map<string, { kind: Kind; event: Record<string, unknown> }[]>()
const spans: ReadableSpan[] = []

function recorded(channel: string) {
    return published.get(channel) ?? []
}

/** What the tests make fail: the drivers below fail when they see it. */
const boom = 'boom'
let taskFails = false

const Receipt = defineMail({ name: 'receipt', subject: 'Receipt', view: () => mailLayout(html`<p>Paid.</p>`) })
const Refused = defineMail({ name: 'refused', subject: boom, view: () => mailLayout(html`<p>Never sent.</p>`) })
const Code = defineNotification({
    name: 'login.code',
    via: ['sms'],
    sms: (_recipient: { name: string }, data: { text: string }) => ({ text: data.text }),
})
const Ship = defineJob({ name: 'ship', handle(_payload: { order: number }) {} })
const Explode = defineJob({
    name: 'explode',
    tries: 1,
    handle() {
        throw new Error('the job broke')
    },
})
const Fail = defineCommand({
    name: 'audit:fail',
    description: 'Fails.',
    run() {
        throw new Error('the command broke')
    },
})
const Audit = defineSchedule((schedule) => {
    schedule.call('audit.task', () => {
        if (taskFails) throw new Error('the task broke')
    })
})
const Flow = defineWorkflow('audit.flow', async (run, input: { fail: boolean }) => {
    await run.step('only', () => {
        if (input.fail) throw new PermanentFailure('the step gave up')
    })
})

const auditing = defineProvider({
    name: 'auditing',
    config(config) {
        config.storage.disks.scratch = { driver: 'scratch' }
        config.storage.default = 'scratch'
        config.broadcasting.connections.flaky = { driver: 'flaky' }
    },
    register(app) {
        app.add(Ship, Explode, Fail, Audit, Flow)
        app.tracing().processor({ onEnd: (span) => void spans.push(span) })
        app.storage().extend('scratch', (context) => new MemoryDisk({ clock: context.clock }))
        app.cache().extend('flaky', (context) => {
            const store = new MemoryCacheStore(context.clock)
            const put = store.put.bind(store)
            store.put = async (key, value, ttl) => {
                if (key.endsWith(boom)) throw new Error('the store is down')
                return put(key, value, ttl)
            }
            return store
        })
        app.mail().extend('flaky', () => ({
            send: async (message) => {
                if (message.subject === boom) throw new Error('the server refused')
                return { id: 'sent' }
            },
        }))
        app.notification().extend('sms', () => ({
            send: async (_recipient, message) => {
                if ((message as { text: string }).text === boom) throw new Error('no signal')
            },
        }))
        app.broadcast().extend('flaky', () => ({
            publish: async (message) => {
                if (message.event === boom) throw new Error('the server refused')
            },
        }))
    },
})

const application = Application.configure({ basePath: join(import.meta.dirname, '..', 'fixtures', 'app') })
    .withProviders([auditing])
    .withRouting((routing) => {
        routing
            .web(web)
            .api((route) => {
                route.get('/broken', () => {
                    throw new Error('the handler broke')
                })
            })
            .health('/up')
    })
    .create()

const env = {
    LOG_CHANNEL: 'null',
    DB_CONNECTION: 'sqlite',
    DB_DATABASE: ':memory:',
    CACHE_STORE: 'flaky',
    QUEUE_CONNECTION: 'sync',
    MAIL_MAILER: 'flaky',
    MAIL_FROM_ADDRESS: 'shop@example.com',
    BROADCAST_CONNECTION: 'flaky',
}

/** A server bundle whose render throws for a page whose `mode` prop is `throw`. */
const folder = mkdtempSync(join(tmpdir(), 'mimar-tracing-'))
const bundle = join(folder, 'pages.mjs')
writeFileSync(
    bundle,
    `export default async function render(page) {
    if (page.props.mode === 'throw') throw new ReferenceError('window is not defined')
    return { head: [], body: '<div id="app">' + page.component + '</div>' }
}
`,
)

interface Row {
    readonly channel: string
    /** What the start event carries: the documented payload. */
    readonly payload: readonly string[]
    /** Makes the framework publish once, and succeed. */
    succeed(app: TestApplication): Promise<unknown>
    /** Makes the framework publish once, and fail. */
    fail(app: TestApplication): Promise<unknown>
    /** How the failure shows: an error event, or what the settled event says. */
    readonly failure: 'error' | ((settled: Record<string, unknown>) => boolean)
    /** The name of the span the tracer makes. */
    readonly span: string
    /** Another application, when the shared one cannot publish on the channel. */
    readonly app?: () => Promise<TestApplication>
}

/** Runs `work` in a span of its own, so that the spans that need a parent have one. */
const inSpan = (app: TestApplication, work: () => PromiseLike<unknown>) =>
    app.app.scope(() =>
        tracing.span('audit', async () => {
            try {
                await work()
            } catch {}
        }),
    )

const rows: readonly Row[] = [
    {
        channel: 'mimar:http.request',
        payload: ['request'],
        succeed: (app) => app.get('/items/7'),
        fail: (app) => app.get('/api/broken'),
        // The kernel answers a failure with its error page: the request ends, with status 500.
        failure: (settled) => (settled.result as { statusCode: number }).statusCode === 500,
        span: 'GET /items/{id}',
    },
    {
        channel: 'mimar:db.query',
        payload: ['connection', 'driver', 'operation', 'sql', 'bindings', 'inTransaction', 'rows', 'durationMs'],
        succeed: (app) => inSpan(app, () => db.select(sql`select ${1} as one`)),
        fail: (app) => inSpan(app, () => db.select(sql`select * from nowhere`)),
        failure: 'error',
        span: 'SELECT',
    },
    {
        channel: 'mimar:cache.operation',
        payload: ['store', 'operation', 'key'],
        succeed: (app) => inSpan(app, () => cache.put('fine', 1, '1 minute')),
        fail: (app) => inSpan(app, () => cache.put(boom, 1, '1 minute')),
        failure: 'error',
        span: 'cache.put',
    },
    {
        channel: 'mimar:queue.job',
        payload: ['connection', 'queue', 'name', 'id', 'attempt', 'traceparent'],
        succeed: (app) => inSpan(app, () => Ship.dispatch({ order: 7 })),
        fail: (app) => inSpan(app, () => Explode.dispatch({})),
        // A job's failure is the job's to handle: the attempt ends with its outcome and what it failed with.
        failure: (settled) => settled.outcome === 'failed' && settled.failure instanceof Error,
        span: 'ship',
    },
    {
        channel: 'mimar:httpClient.request',
        payload: ['method', 'url', 'headers', 'attempt', 'status'],
        succeed: (app) => inSpan(app, () => http.get('https://api.test/ok')),
        fail: (app) => inSpan(app, () => http.get('https://api.test/down')),
        failure: 'error',
        span: 'GET',
    },
    {
        channel: 'mimar:console.command',
        payload: ['name', 'argv'],
        succeed: (app) => app.command('greet', ['Ada']),
        fail: (app) => app.command('audit:fail'),
        failure: 'error',
        span: 'greet',
    },
    {
        channel: 'mimar:schedule.task',
        payload: ['task'],
        succeed: async (app) => {
            taskFails = false
            await app.app.runSchedule('2026-12-07T10:00:00Z')
        },
        fail: async (app) => {
            taskFails = true
            await app.app.runSchedule('2026-12-07T10:01:00Z')
        },
        // The scheduler reports a task's failure and goes on: the run ends with its outcome.
        failure: (settled) => settled.outcome === 'failed' && settled.failure instanceof Error,
        span: 'audit.task',
    },
    {
        channel: 'mimar:mail.send',
        payload: ['mailer', 'message'],
        succeed: (app) => inSpan(app, () => mail.to('ada@example.com').send(Receipt.with())),
        fail: (app) => inSpan(app, () => mail.to('ada@example.com').send(Refused.with())),
        failure: 'error',
        span: 'mail.send',
    },
    {
        channel: 'mimar:notification.send',
        payload: ['notification', 'channel', 'recipient', 'id'],
        succeed: (app) => inSpan(app, () => notify({ name: 'Ada' }, Code.with({ text: 'Your code is 4' }))),
        fail: (app) => inSpan(app, () => notify({ name: 'Ada' }, Code.with({ text: boom }))),
        failure: 'error',
        span: 'notification.send',
    },
    {
        channel: 'mimar:view.render',
        payload: ['name', 'renderer', 'via'],
        succeed: (app) => app.get('/'),
        fail: (app) => app.get('/broken'),
        failure: 'error',
        span: 'view.render',
        app: async () => {
            const app = await inertiaApp(
                (route) => {
                    route.get('/', () => inertia.render('Home', {}))
                    route.get('/broken', () => inertia.render('Home', { mode: 'throw' }))
                },
                {
                    env: { INERTIA_SSR: 'true', INERTIA_SSR_BUNDLE: bundle, INERTIA_SSR_WORKERS: '1' },
                    configure: (builder) =>
                        builder.withProviders([
                            defineProvider({
                                name: 'spans',
                                register: (registrar) => void registrar.tracing().processor({ onEnd: (span) => void spans.push(span) }),
                            }),
                        ]),
                },
            )
            return app
        },
    },
    {
        channel: 'mimar:storage.operation',
        payload: ['disk', 'operation', 'path'],
        succeed: (app) => inSpan(app, () => storage.put('notes/a.txt', 'a')),
        fail: (app) => inSpan(app, () => storage.copy('notes/missing.txt', 'notes/b.txt')),
        failure: 'error',
        span: 'storage.put',
    },
    {
        channel: 'mimar:broadcast.publish',
        payload: ['connection', 'event', 'channels'],
        succeed: (app) => inSpan(app, () => broadcast.send(channel('orders'), 'OrderShipped', { orderId: 7 })),
        fail: (app) => inSpan(app, () => broadcast.send(channel('orders'), boom)),
        failure: 'error',
        span: 'broadcast.publish',
    },
    {
        channel: 'mimar:workflow.advance',
        payload: ['run', 'workflow'],
        succeed: (app) => app.app.scope(() => Flow.start({ fail: false })),
        fail: (app) => app.app.scope(() => Flow.start({ fail: true })),
        // A run that fails is recorded as failed: the advance ends with that outcome.
        failure: (settled) => settled.outcome === 'failed',
        span: 'workflow audit.flow',
    },
    {
        channel: 'mimar:workflow.step',
        payload: ['run', 'workflow', 'step', 'attempt'],
        succeed: (app) => app.app.scope(() => Flow.start({ fail: false })),
        fail: (app) => app.app.scope(() => Flow.start({ fail: true })),
        failure: (settled) => settled.outcome === 'failed',
        span: 'step only',
    },
    {
        channel: 'mimar:tracing.span',
        payload: ['name', 'attributes'],
        succeed: (app) => app.app.scope(() => tracing.span('import rows', { rows: 3 }, async () => {})),
        fail: (app) =>
            app.app
                .scope(() =>
                    tracing.span('import rows', async () => {
                        throw new Error('the import broke')
                    }),
                )
                .catch(() => {}),
        failure: 'error',
        span: 'import rows',
    },
]

describe('the tracing channels', () => {
    const subscribers: [string, Record<Kind, (event: unknown) => void>][] = []
    let shared: TestApplication
    const others: TestApplication[] = []

    before(async () => {
        for (const channel of Tracer.channels) {
            const handlers = Object.fromEntries(
                kinds.map((kind) => [
                    kind,
                    (event: unknown) => {
                        const list = published.get(channel) ?? []
                        list.push({ kind, event: { ...(event as Record<string, unknown>) } })
                        published.set(channel, list)
                    },
                ]),
            ) as Record<Kind, (event: unknown) => void>
            diagnostics.tracingChannel(channel).subscribe(handlers)
            subscribers.push([channel, handlers])
        }
        shared = await createTestApp(application, { env })
        await shared.app.scope(() => {
            http.fake({ 'api.test/ok': http.response({ ok: true }), 'api.test/down': http.failedConnection('connection refused') })
        })
    })

    after(async () => {
        for (const [channel, handlers] of subscribers) diagnostics.tracingChannel(channel).unsubscribe(handlers)
        await shared.app.close()
        for (const other of others) await other.app.close()
        rmSync(folder, { recursive: true, force: true })
    })

    test('every channel the tracer follows has a row', () => {
        assert.deepEqual(rows.map((row) => row.channel).sort(), [...Tracer.channels].sort())
    })

    for (const row of rows) {
        test(row.channel, async () => {
            let app = shared
            if (row.app !== undefined) {
                app = await row.app()
                others.push(app)
            }

            published.clear()
            spans.length = 0
            await row.succeed(app)
            const succeeded = recorded(row.channel)
            assert.equal(succeeded[0]?.kind, 'start', `${row.channel} published nothing`)
            for (const key of row.payload) assert.ok(key in succeeded[0]!.event, `the start event of ${row.channel} has no "${key}"`)
            assert.ok(
                succeeded.some(({ kind }) => kind === 'asyncEnd' || kind === 'end'),
                `${row.channel} never ended: ${succeeded.map(({ kind }) => kind).join(', ')}`,
            )
            assert.ok(!succeeded.some(({ kind }) => kind === 'error'), `${row.channel} published an error`)
            const span = spans.find((one) => one.name === row.span)
            assert.ok(span, `no span named "${row.span}": ${spans.map((one) => one.name).join(', ')}`)
            assert.equal(span.status.code, 'unset')

            published.clear()
            spans.length = 0
            await row.fail(app)
            const failed = recorded(row.channel)
            assert.equal(failed[0]?.kind, 'start', `${row.channel} published nothing for the failure`)
            if (row.failure === 'error') {
                const error = failed.find(({ kind }) => kind === 'error')
                assert.ok(error, `${row.channel} published no error: ${failed.map(({ kind }) => kind).join(', ')}`)
                assert.ok(error.event.error !== undefined, 'the error event carries the error')
            } else {
                const settled = failed.findLast(({ kind }) => kind === 'asyncEnd')
                assert.ok(settled && row.failure(settled.event), `${row.channel} did not record the failure`)
            }
            const failure = spans.find((one) => one.status.code === 'error')
            assert.ok(failure, `no failed span: ${spans.map((one) => `${one.name} ${one.status.code}`).join(', ')}`)
            assert.ok(typeof failure.attributes['error.type'] === 'string', 'the failed span has an error.type')
        })
    }
})
