// Verifies the Node.js and TypeScript facts the framework is built on, and prints a Markdown report.
// Run it on every Node release the framework claims to support: `node tools/verify-platform.ts > report.md`.
// It exits non-zero when a required fact does not hold.
import { AsyncLocalStorage } from 'node:async_hooks'
import { execFileSync, spawnSync } from 'node:child_process'
import { argon2Sync, getRandomValues } from 'node:crypto'
import diagnostics from 'node:diagnostics_channel'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { styleText, parseArgs, parseEnv } from 'node:util'

interface Finding {
    question: string
    required: boolean
    holds: boolean
    evidence: string[]
}

const findings: Finding[] = []
const warnings: string[] = []
process.on('warning', (warning) => warnings.push(`${warning.name}: ${warning.message}`))

function check(question: string, required: boolean, run: () => string[] | Promise<string[]>): Promise<void> {
    return Promise.resolve()
        .then(run)
        .then(
            (evidence) => void findings.push({ question, required, holds: true, evidence }),
            (error: unknown) =>
                void findings.push({ question, required, holds: false, evidence: [String((error as Error)?.stack ?? error)] }),
        )
}

function ensure(condition: unknown, message: string): asserts condition {
    if (!condition) throw new Error(message)
}

const root = join(import.meta.dirname, '..')
const scratch = mkdtempSync(join(tmpdir(), 'mimar-platform-'))

function runNode(args: string[], cwd = scratch) {
    const result = spawnSync(process.execPath, args, { cwd, encoding: 'utf8' })
    return { status: result.status, output: `${result.stdout}${result.stderr}`.trim() }
}

function tsc(args: string[]) {
    const result = spawnSync(process.execPath, [join(root, 'node_modules', 'typescript', 'bin', 'tsc'), ...args], {
        cwd: scratch,
        encoding: 'utf8',
    })
    return { status: result.status, output: `${result.stdout}${result.stderr}`.trim() }
}

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex')

// 1. Temporal ------------------------------------------------------------------------------------------------------
await check('1. `Temporal` is available without a flag and behaves per the specification', true, () => {
    ensure(typeof Temporal === 'object', 'globalThis.Temporal is missing')
    const instant = Temporal.Instant.from('2026-12-04T10:15:30.123456789Z')
    ensure(instant.epochNanoseconds === 1796379330123456789n, `Instant nanoseconds: ${instant.epochNanoseconds}`)
    ensure(JSON.stringify({ at: instant }) === '{"at":"2026-12-04T10:15:30.123456789Z"}', 'Instant JSON')
    ensure(Temporal.Instant.from(instant.toString()).equals(instant), 'Instant round trip')
    const date = Temporal.PlainDate.from('2024-02-29').add({ years: 1 })
    ensure(date.toString() === '2025-02-28', `PlainDate constrain: ${date}`)
    const dateTime = Temporal.PlainDateTime.from('2026-12-31T23:59:59').add({ seconds: 1 })
    ensure(dateTime.toString() === '2027-01-01T00:00:00', `PlainDateTime: ${dateTime}`)
    const gap = Temporal.ZonedDateTime.from('2026-03-08T02:30[America/New_York]')
    ensure(gap.toString() === '2026-03-08T03:30:00-04:00[America/New_York]', `DST gap: ${gap}`)
    const overlap = Temporal.ZonedDateTime.from(
        { timeZone: 'America/New_York', year: 2026, month: 11, day: 1, hour: 1, minute: 30 },
        { disambiguation: 'later' },
    )
    ensure(overlap.offset === '-05:00', `DST overlap: ${overlap}`)
    const span = Temporal.Duration.from({ hours: 25 }).round({ largestUnit: 'day', relativeTo: Temporal.PlainDate.from('2026-01-01') })
    ensure(span.toString() === 'P1DT1H', `Duration: ${span}`)
    ensure(Temporal.Duration.from('PT90M').total('hour') === 1.5, 'Duration.total')
    return [
        `Node ${process.version}: \`typeof Temporal\` is \`${typeof Temporal}\`, no flag.`,
        `Instant: nanosecond precision, \`JSON.stringify\` gives the ISO string, \`Instant.from(instant.toString())\` round-trips.`,
        `PlainDate: 2024-02-29 + 1 year = ${date} (constrained). PlainDateTime rolls into the next year correctly.`,
        `ZonedDateTime: 02:30 on the 2026-03-08 New York gap resolves to ${gap.toString()}; the 2026-11-01 overlap with \`disambiguation: 'later'\` has offset ${overlap.offset}.`,
        `Duration: 25 hours balanced from 2026-01-01 is ${span}; PT90M totals 1.5 hours.`,
    ]
})

// 2. TypeScript's lib for Temporal ---------------------------------------------------------------------------------
await check('2. The TypeScript 7 `lib` entry that types `Temporal`', true, () => {
    writeFileSync(
        join(scratch, 'temporal.ts'),
        'export const at: Temporal.Instant = Temporal.Now.instant()\nexport const day: number = Temporal.PlainDate.from("2026-12-04").dayOfWeek\n',
    )
    const base = ['--noEmit', '--target', 'es2024', '--module', 'nodenext', '--types', '', 'temporal.ts']
    const without = tsc([...base, '--lib', 'es2024'])
    const withLib = tsc([...base, '--lib', 'es2024,esnext.temporal'])
    ensure(without.status !== 0, 'Temporal type-checked without the lib entry')
    ensure(withLib.status === 0, withLib.output)
    return [
        `${tsc(['--version']).output}: \`"lib": ["es2024", "esnext.temporal"]\` types \`Temporal\`; without \`esnext.temporal\` the same file fails with: ${without.output.split('\n')[0]}`,
    ]
})

// 3. Argon2 --------------------------------------------------------------------------------------------------------
await check('3. `crypto.argon2`: present, RFC 9106 output, cost of the presets', true, () => {
    // RFC 9106 §5.3, the Argon2id test vector.
    const tag = argon2Sync('argon2id', {
        message: new Uint8Array(32).fill(0x01),
        nonce: new Uint8Array(16).fill(0x02),
        secret: new Uint8Array(8).fill(0x03),
        associatedData: new Uint8Array(12).fill(0x04),
        parallelism: 4,
        tagLength: 32,
        memory: 32,
        passes: 3,
    })
    const expected = '0d640df58d78766c08c037a34a8b53c9d01ef0452d75b65eb52520e96b01e659'
    ensure(hex(tag) === expected, `RFC 9106 Argon2id vector: got ${hex(tag)}`)

    const presets = {
        low: { memory: 1024, passes: 1, parallelism: 1 },
        standard: { memory: 65536, passes: 3, parallelism: 1 },
        high: { memory: 262144, passes: 4, parallelism: 1 },
    }
    const timings: string[] = []
    for (const [name, preset] of Object.entries(presets)) {
        const nonce = getRandomValues(new Uint8Array(16))
        const started = performance.now()
        const rounds = name === 'high' ? 2 : 5
        for (let round = 0; round < rounds; round++)
            argon2Sync('argon2id', { message: 'correct horse battery staple', nonce, tagLength: 32, ...preset })
        timings.push(
            `\`${name}\` (m = ${preset.memory / 1024} MiB, t = ${preset.passes}, p = ${preset.parallelism}): ${((performance.now() - started) / rounds).toFixed(1)} ms per hash`,
        )
    }
    const argonWarnings = warnings.filter((warning) => /argon/i.test(warning))
    return [
        '`crypto.argon2` and `crypto.argon2Sync` exist. The RFC 9106 §5.3 Argon2id test vector produces the expected tag `0d640df5…6b01e659`.',
        "The function returns the raw tag; the PHC string (`$argon2id$v=19$m=…,t=…,p=…$salt$hash`, unpadded base64) is the framework's own encoding, so interoperability with other implementations is a matter of that encoding, tested in the hash module against known PHC strings.",
        argonWarnings.length === 0 ? 'No ExperimentalWarning was emitted on first use.' : `Warnings on use: ${argonWarnings.join('; ')}`,
        ...timings.map((timing) => `Timing on this machine: ${timing}.`),
    ]
})

// 4. Type stripping --------------------------------------------------------------------------------------------------
await check('4. Type stripping runs the syntax the conventions use and refuses the rest', true, () => {
    writeFileSync(
        join(scratch, 'allowed.ts'),
        [
            "import type { Server } from 'node:http'",
            'interface Shape { readonly kind: string }',
            'type Pair<A, B = A> = [A, B]',
            'declare const declared: unique symbol',
            'abstract class Base { abstract name(): string; protected value = 1 }',
            'class Child extends Base { override name(): string { return "child" } #secret = 2; static of<T>(value: T): T { return value } }',
            'const shape = { kind: "x" } satisfies Shape',
            'const pair = [1, 2] as Pair<number>',
            'function generic<const T extends readonly unknown[]>(...items: T): T { return items }',
            'let server: Server | undefined',
            'export type { Shape }',
            'console.log(JSON.stringify([new Child().name(), shape.kind, pair, generic(1, 2), Child.of(3), server ?? null]))',
        ].join('\n'),
    )
    const allowed = runNode(['allowed.ts'])
    ensure(allowed.status === 0 && allowed.output.includes('["child","x",[1,2],[1,2],3,null]'), allowed.output)

    const refused: string[] = []
    for (const [name, code] of Object.entries({
        enum: 'enum Color { Red }\n',
        'parameter property': 'class A { constructor(private readonly x: number) {} }\n',
        'value namespace': 'namespace N { export const x = 1 }\n',
        decorator: 'function d(value: unknown) {}\n@d class A {}\n',
    })) {
        const file = `refused-${name.replace(/ /g, '-')}.ts`
        writeFileSync(join(scratch, file), code)
        const result = runNode([file])
        ensure(result.status !== 0, `${name} ran under type stripping`)
        refused.push(
            `${name}: ${result.output
                .split('\n')
                .find((line) => /Error|error/.test(line))
                ?.trim()}`,
        )
    }

    writeFileSync(join(scratch, 'enum.ts'), 'export enum Color { Red }\n')
    const erasable = tsc(['--noEmit', '--erasableSyntaxOnly', '--module', 'nodenext', '--types', '', 'enum.ts'])
    ensure(erasable.status !== 0 && /TS1294/.test(erasable.output), erasable.output)

    mkdirSync(join(scratch, 'node_modules', 'typed-package'), { recursive: true })
    writeFileSync(
        join(scratch, 'node_modules', 'typed-package', 'package.json'),
        '{"name":"typed-package","type":"module","exports":"./index.ts"}',
    )
    writeFileSync(join(scratch, 'node_modules', 'typed-package', 'index.ts'), 'export const x: number = 1\n')
    writeFileSync(join(scratch, 'uses-package.ts'), "import { x } from 'typed-package'\nconsole.log(x)\n")
    const inModules = runNode(['uses-package.ts'])
    ensure(inModules.status !== 0 && /ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING/.test(inModules.output), inModules.output)

    const dist = runNode([
        '--input-type=module',
        '-e',
        `import(${JSON.stringify(join(root, 'packages', 'mimar', 'dist', 'index.js'))}).then(() => console.log('dist loads'))`,
    ])
    ensure(dist.status === 0 && dist.output.includes('dist loads'), `${dist.output} (run pnpm build first)`)

    return [
        'Runs unflagged: `import type`, interfaces, generic type aliases with defaults, `declare const … unique symbol`, abstract classes and members, `override`, `#private` fields, `satisfies`, `as`, `const` type parameters, type-only re-exports.',
        ...refused.map((line) => `Refused at run time, ${line}`),
        `\`tsc --erasableSyntaxOnly\` rejects an enum: ${erasable.output.split('\n')[0]}`,
        `A \`.ts\` file inside \`node_modules\` is refused: ${inModules.output
            .split('\n')
            .find((line) => line.includes('ERR_'))
            ?.trim()}. The framework therefore publishes JavaScript.`,
        '`packages/mimar/dist`, built by `tsc` with `rewriteRelativeImportExtensions`, loads in Node.',
    ]
})

// 5. node:sqlite -----------------------------------------------------------------------------------------------------
await check('5. `node:sqlite` has what the SQLite driver needs', true, async () => {
    const sqlite = await import('node:sqlite')
    const Database = (sqlite as { Database?: typeof sqlite.DatabaseSync }).Database ?? sqlite.DatabaseSync
    const path = join(scratch, 'verify.sqlite')
    const db = new Database(path, { timeout: 5000 })
    const journal = db.prepare('PRAGMA journal_mode = WAL').get() as { journal_mode: string }
    ensure(journal.journal_mode === 'wal', `journal_mode: ${journal.journal_mode}`)
    const busy = db.prepare('PRAGMA busy_timeout').get() as Record<string, number>
    db.exec('CREATE TABLE things (id INTEGER PRIMARY KEY, big INTEGER, real REAL, text TEXT, blob BLOB, json TEXT, at TEXT, empty TEXT)')
    db.function('double_it', (value: unknown) => Number(value) * 2)

    db.exec('BEGIN IMMEDIATE')
    const insert = db.prepare('INSERT INTO things (big, real, text, blob, json, at, empty) VALUES (?, ?, ?, ?, ?, ?, ?)')
    const at = Temporal.Instant.from('2026-12-04T10:15:30.123456789Z')
    const result = insert.run(
        9007199254740993n,
        0.1,
        'héllo',
        new Uint8Array([0, 1, 255]),
        JSON.stringify({ a: [1, 2] }),
        at.toString(),
        null,
    )
    db.exec('COMMIT')
    db.exec('BEGIN IMMEDIATE')
    insert.run(1, 1, 'rolled back', null, null, null, null)
    db.exec('ROLLBACK')

    const select = db.prepare('SELECT *, double_it(real) AS doubled FROM things')
    select.setReadBigInts(true)
    const rows = select.all() as Record<string, unknown>[]
    ensure(rows.length === 1, `rows after rollback: ${rows.length}`)
    const row = rows[0]!
    ensure(row.big === 9007199254740993n, `bigint: ${String(row.big)}`)
    ensure(row.real === 0.1 && row.doubled === 0.2, 'real')
    ensure(row.text === 'héllo', 'text')
    ensure(row.blob instanceof Uint8Array && hex(row.blob as Uint8Array) === '0001ff', 'blob')
    ensure(JSON.parse(row.json as string).a[1] === 2, 'json')
    ensure(Temporal.Instant.from(row.at as string).equals(at), 'instant as ISO text')
    ensure(row.empty === null, 'null')
    db.close()

    writeFileSync(
        join(scratch, 'sqlite-worker.mjs'),
        `import { DatabaseSync } from 'node:sqlite'
import { parentPort } from 'node:worker_threads'
const db = new DatabaseSync(${JSON.stringify(path)})
parentPort.postMessage(db.prepare('SELECT count(*) AS n FROM things').get().n)
`,
    )
    writeFileSync(
        join(scratch, 'sqlite-main.mjs'),
        `import { Worker } from 'node:worker_threads'
const worker = new Worker(new URL('./sqlite-worker.mjs', import.meta.url))
worker.on('message', (n) => { console.log('worker rows', n); worker.terminate() })
`,
    )
    const worker = runNode(['sqlite-main.mjs'])
    ensure(worker.output.includes('worker rows 1'), worker.output)

    const sqliteWarnings = warnings.filter((warning) => /sqlite/i.test(warning))
    return [
        `Class names exported: ${Object.keys(sqlite)
            .filter((key) => /^[A-Z]/.test(key))
            .join(', ')}.`,
        `Prepared statements with \`run\`, \`get\`, \`all\`; \`lastInsertRowid\` = ${result.lastInsertRowid}; \`BEGIN IMMEDIATE\`, \`COMMIT\` and \`ROLLBACK\` behave; WAL mode on a file database; \`timeout\` option sets \`busy_timeout\` = ${Object.values(busy)[0]} ms; user functions with \`db.function\`.`,
        'Round trip: a bigint beyond 2^53 with `setReadBigInts(true)`, a REAL, UTF-8 text, a BLOB as `Uint8Array`, JSON as text, a `Temporal.Instant` as ISO 8601 text with nanoseconds, and NULL.',
        'A worker thread opens the same file and reads the committed row.',
        sqliteWarnings.length === 0 ? 'No ExperimentalWarning was emitted.' : `Warnings: ${sqliteWarnings.join('; ')}`,
    ]
})

// 6. Database drivers ------------------------------------------------------------------------------------------------
findings.push({
    question: '6. `pg` and `mysql2` round-trip instants, dates, decimals, big integers, JSON and binary values',
    required: false,
    holds: false,
    evidence: [
        'Not run here: it needs PostgreSQL and MySQL servers and the two driver packages. It runs with the database drivers, against the services in `tools/services/compose.yaml`.',
    ],
})

// 7. Built-ins -------------------------------------------------------------------------------------------------------
await check(
    '7. `util.parseEnv`, `util.parseArgs`, `util.styleText`, `import.meta`, `AsyncLocalStorage` with `node:test`, `tracingChannel`',
    true,
    async () => {
        const env = parseEnv('A=1\nB="two words"\n# comment\nC=\'single\'\nexport D=4\nE=with=equals\n')
        ensure(env.A === '1' && env.B === 'two words' && env.C === 'single' && env.E === 'with=equals', JSON.stringify(env))

        const parsed = parseArgs({
            args: ['migrate', '--force', '--step=2', '-v', '--no-seed'],
            options: {
                force: { type: 'boolean' },
                step: { type: 'string' },
                verbose: { type: 'boolean', short: 'v' },
                seed: { type: 'boolean' },
            },
            allowPositionals: true,
            allowNegative: true,
        })
        ensure(parsed.positionals[0] === 'migrate' && parsed.values.step === '2' && parsed.values.seed === false, JSON.stringify(parsed))

        const plain = styleText('red', 'text', { validateStream: true, stream: process.stdout })
        const forced = styleText('red', 'text', { validateStream: false })
        ensure(forced === '\u001b[31mtext\u001b[39m', JSON.stringify(forced))

        ensure(
            import.meta.dirname === join(root, 'tools') && import.meta.filename.endsWith('verify-platform.ts') && import.meta.main === true,
            'import.meta',
        )

        writeFileSync(
            join(scratch, 'scope.test.ts'),
            `import { AsyncLocalStorage } from 'node:async_hooks'
import { test } from 'node:test'
import assert from 'node:assert/strict'
const storage = new AsyncLocalStorage<string>()
for (const name of ['first', 'second', 'third']) {
    test(name, () => storage.run(name, async () => {
        await new Promise((resolve) => setTimeout(resolve, 5))
        await Promise.all([1, 2].map(async () => assert.equal(storage.getStore(), name)))
        await test.mock.fn(async () => assert.equal(storage.getStore(), name))()
    }))
}
test('outside a scope', () => assert.equal(storage.getStore(), undefined))
`,
        )
        const scoped = runNode(['--test', '--test-concurrency=4', 'scope.test.ts'])
        ensure(scoped.status === 0, scoped.output)

        const channel = diagnostics.tracingChannel<{ name: string }>('mimar:verify')
        const seen: string[] = []
        channel.subscribe({
            start: (context) => void seen.push(`start ${context.name}`),
            end: () => void seen.push('end'),
            asyncStart: () => void seen.push('asyncStart'),
            asyncEnd: () => void seen.push('asyncEnd'),
            error: () => void seen.push('error'),
        })
        const storage = new AsyncLocalStorage<string>()
        const traced = await storage.run('outer', () => channel.tracePromise(async () => storage.getStore(), { name: 'work' }))
        ensure(traced === 'outer', 'scope through tracePromise')
        ensure(seen.join(',') === 'start work,end,asyncStart,asyncEnd', seen.join(','))

        return [
            `\`util.parseEnv\` handles quotes, comments, \`export\` prefixes and \`=\` in values: ${JSON.stringify(env)}.`,
            `\`util.parseArgs\` gives positionals, \`--name=value\`, short flags and \`--no-name\` with \`allowNegative\`: ${JSON.stringify(parsed.values)}.`,
            `\`util.styleText\` respects the stream (${plain === 'text' ? 'no colour when stdout is not a terminal' : 'colour on this terminal'}) and colours when \`validateStream: false\`.`,
            '`import.meta.dirname`, `import.meta.filename` and `import.meta.main` are set.',
            '`AsyncLocalStorage.run` keeps each concurrent `node:test` test in its own store across timers, `Promise.all` and mocks; outside `run` the store is `undefined`.',
            `\`diagnostics_channel.tracingChannel\` publishes ${seen.join(' → ')} for \`tracePromise\`, and the scope survives it.`,
        ]
    },
)

// Report -----------------------------------------------------------------------------------------------------------
const failed = findings.filter((finding) => finding.required && !finding.holds)
const lines = [
    `# Platform verification`,
    '',
    `Run on ${new Date().toISOString().slice(0, 10)} with Node ${process.version} on ${process.platform}/${process.arch}, ${execFileSync(process.execPath, [join(root, 'node_modules', 'typescript', 'bin', 'tsc'), '--version'], { encoding: 'utf8' }).trim()}.`,
    `Produced by \`node tools/verify-platform.ts\`. ${failed.length === 0 ? 'Every required fact holds.' : `${failed.length} required fact(s) do not hold.`}`,
    '',
]
for (const finding of findings.sort((a, b) => a.question.localeCompare(b.question))) {
    lines.push(`## ${finding.question}`, '', `**${finding.holds ? 'Holds' : finding.required ? 'Does not hold' : 'Not checked'}.**`, '')
    for (const line of finding.evidence) lines.push(`- ${line.replaceAll('\n', '\n  ')}`)
    lines.push('')
}
console.log(lines.join('\n'))
if (failed.length > 0) process.exitCode = 1
