// The benchmark harness. One fixed methodology for every HTTP benchmark:
//
//   - the server runs in its own process; the load generator (./load.ts) in worker threads of this one;
//   - a warm-up, then a measured run, with fixed connection count and duration;
//   - every result records the Node version, the machine and the methodology next to the numbers;
//   - results are compared only with results from the same machine.
//
//   pnpm bench scope            run the scope-overhead benchmark and write results/scope.json
//   pnpm bench overhead         the framework's request overhead (http/app.ts) against bare node:http; with BENCH_BASE,
//                               a checkout of another commit with its dependencies installed (CI: the commit a change is
//                               based on), also against that commit's framework, to judge the change on any machine
//   pnpm bench database         a post list from PostgreSQL (database/app.ts) against a hand-written pg handler;
//                               BENCH_POSTGRES_URL (or TEST_POSTGRES_URL) names the database, whose bench_* tables it
//                               makes and drops
//   pnpm bench boot             the cold boot of database/app.ts (the built package, so run `pnpm build` first), with
//                               discovery and with the optimize manifest
//   pnpm bench memory           database/app.ts's memory idle, and its growth over 100,000 requests (the built package)
//   pnpm bench laravel          Laravel's public benchmark application (laravel/app.ts) on MySQL; BENCH_MYSQL_URL (or
//                               TEST_MYSQL_URL) names the database, whose bench_* tables it makes and drops
//   pnpm bench websockets       the WebSocket server (websockets/server.ts): memory with 10,000 idle connections, and
//                               the latency of events fanned out to 1,000 of them, from one process and from two
//                               scaled through Redis; BENCH_REDIS_URL (or TEST_REDIS_URL) names the Redis server
//   pnpm bench:check            check the results against budgets.json
//
// BENCH_WARMUP_SECONDS, BENCH_DURATION_SECONDS and BENCH_ROUNDS shorten a run (CI), and are recorded with its results.
import { spawn, spawnSync } from 'node:child_process'
import { createHash, createHmac, randomUUID } from 'node:crypto'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { cpus, totalmem } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { createClient } from 'redis'
import WebSocket from 'ws'
import { seed, unseed } from './database/seed.ts'
import { seedChirps, unseedChirps } from './laravel/seed.ts'
import { load } from './load.ts'

const setting = (name: string, fallback: number) => (process.env[name] === undefined ? fallback : Number(process.env[name]))
const method = {
    warmupSeconds: setting('BENCH_WARMUP_SECONDS', 3),
    durationSeconds: setting('BENCH_DURATION_SECONDS', 10),
    connections: 50,
    /** Servers compared with each other are loaded in turn this many times; each figure is the median. */
    rounds: setting('BENCH_ROUNDS', 3),
}
const directory = import.meta.dirname

/** The environment of a framework application started for a benchmark. */
const productionEnv = {
    APP_ENV: 'production',
    APP_KEY: `base64:${Buffer.alloc(32, 1).toString('base64')}`,
    APP_URL: 'http://127.0.0.1',
    LOG_CHANNEL: 'null',
}

interface Scenario {
    name: string
    args: string[]
    /** The path requested; `/` when omitted. */
    path?: string
}

interface Measurement {
    scenario: string
    requestsPerSecond: number
    /** Milliseconds, to the microsecond. */
    latencyMean: number
    latencyP50: number
    latencyP90: number
    latencyP99: number
    latencyMax: number
    errors: number
}

/** How the HTTP benchmarks load a server, as their results record it. */
const loadGenerator =
    'benchmarks/load.ts: closed-loop keep-alive connections from two worker threads of the harness process, on the same machine as the server; latencies in nanoseconds'

function machine() {
    return {
        node: process.version,
        cpu: cpus()[0]?.model ?? 'unknown',
        cores: cpus().length,
        memoryGigabytes: Math.round(totalmem() / 1024 ** 3),
        platform: `${process.platform}/${process.arch}`,
    }
}

interface Started {
    port: number
    /** The server's memory after a garbage collection; for a server started with the memory probe. */
    memory: () => Promise<NodeJS.MemoryUsage>
    stop: () => Promise<void>
}

/** The line `serve` prints when it listens. */
const serving = /at http:\/\/[^:]+:(\d+) /

async function start(scenario: Scenario): Promise<Started> {
    return startProcess([join(directory, 'http', 'server.ts'), ...scenario.args], /listening (\d+)/)
}

/**
 * Starts a framework application of this folder with `serve`: from its source, or from the built package. An absolute
 * path names an application elsewhere, such as another checkout's, which runs on that checkout's framework.
 */
function serve(app: string, env: Record<string, string>, options: { built?: boolean; probe?: boolean } = {}): Promise<Started> {
    return startProcess(
        [
            ...(options.probe ? ['--expose-gc', '--import', join(directory, 'memory-probe.ts')] : []),
            ...(options.built ? [] : ['--conditions=mimar-source']),
            isAbsolute(app) ? app : join(directory, app),
            'serve',
            '--port=0',
        ],
        serving,
        env,
        options.probe ?? false,
    )
}

/** Starts a server process; with `ipc`, a channel that the memory probe answers on. */
async function startProcess(args: string[], ready: RegExp, env: Record<string, string> = {}, ipc = false): Promise<Started> {
    const child = spawn(process.execPath, args, {
        stdio: ipc ? ['ignore', 'pipe', 'inherit', 'ipc'] : ['ignore', 'pipe', 'inherit'],
        env: { PATH: process.env.PATH ?? '', ...env },
    })
    let output = ''
    const port = await new Promise<number>((resolve, reject) => {
        child.once('error', reject)
        child.once('exit', () => reject(new Error(`The server exited before it was ready: ${output}`)))
        child.stdout!.on('data', (chunk: Buffer) => {
            output += chunk.toString()
            const match = ready.exec(output)
            if (match) resolve(Number(match[1]))
        })
    })
    return {
        port,
        memory: () =>
            new Promise((resolve) => {
                child.once('message', (message) => resolve(message as NodeJS.MemoryUsage))
                child.send('memory')
            }),
        stop: () =>
            new Promise<void>((resolve) => {
                if (child.exitCode !== null) return resolve()
                child.once('exit', () => resolve())
                child.kill('SIGTERM')
            }),
    }
}

/** One measured run against a server that is already running. */
async function measureOnce(
    name: string,
    port: number,
    paths: readonly string[],
    connections = method.connections,
    timing: { warmupSeconds: number; durationSeconds: number } = method,
): Promise<Measurement> {
    const result = await load({
        port,
        paths,
        connections,
        warmupSeconds: timing.warmupSeconds,
        durationSeconds: timing.durationSeconds,
    })
    return {
        scenario: name,
        requestsPerSecond: result.requestsPerSecond,
        latencyMean: result.latency.mean,
        latencyP50: result.latency.p50,
        latencyP90: result.latency.p90,
        latencyP99: result.latency.p99,
        latencyMax: result.latency.max,
        errors: result.errors,
    }
}

/** The median of each figure of several runs of one server, and each run's throughput. */
function median(runs: readonly Measurement[]): Measurement & { roundsRequestsPerSecond: number[] } {
    const middle = (pick: (run: Measurement) => number) => {
        const sorted = runs.map(pick).sort((a, b) => a - b)
        return sorted[Math.floor(sorted.length / 2)]!
    }
    return {
        scenario: runs[0]!.scenario,
        requestsPerSecond: middle((run) => run.requestsPerSecond),
        latencyMean: middle((run) => run.latencyMean),
        latencyP50: middle((run) => run.latencyP50),
        latencyP90: middle((run) => run.latencyP90),
        latencyP99: middle((run) => run.latencyP99),
        latencyMax: middle((run) => run.latencyMax),
        errors: runs.reduce((sum, run) => sum + run.errors, 0),
        roundsRequestsPerSecond: runs.map((run) => run.requestsPerSecond),
    }
}

interface Compared {
    readonly name: string
    readonly paths: readonly string[]
    start(): Promise<Started>
}

/**
 * Measures servers that are compared with each other. All are started, then loaded in turn, round after round, so
 * that a change in the machine's load during the run falls on each of them alike; each figure is the median of the
 * rounds.
 */
async function compare(servers: readonly Compared[]): Promise<ReturnType<typeof median>[]> {
    const started: Started[] = []
    try {
        for (const server of servers) started.push(await server.start())
        const runs: Measurement[][] = servers.map(() => [])
        for (let round = 0; round < method.rounds; round++) {
            for (const [index, server] of servers.entries()) {
                runs[index]!.push(await measureOnce(server.name, started[index]!.port, server.paths))
            }
        }
        return runs.map(median)
    } finally {
        await Promise.all(started.map((server) => server.stop()))
    }
}

/**
 * A batch of the interleaved benchmarks: one second recorded, after a quarter of a second on its new connections; and
 * as many rounds of them as give a server the load compare() gives it, rounds times duration seconds.
 */
const batch = { warmupSeconds: 0.25, durationSeconds: 1 }
const interleavedRounds = Math.max(2, Math.round((method.rounds * method.durationSeconds) / batch.durationSeconds))

/**
 * Measures servers against each other in short batches, so that each figure can be taken as a ratio within a round. All
 * are started and warmed up, then each round loads every server for one batch, the servers of a round within seconds of
 * each other, so that a change in the machine's load falls on them alike. The order changes from round to round, so
 * that each server runs in each place as often: for two, A B then B A; for three, all six orders.
 */
async function interleave(servers: readonly Compared[]): Promise<Measurement[][]> {
    const started: Started[] = []
    try {
        for (const server of servers) started.push(await server.start())
        const run = (index: number, timing: typeof batch) =>
            measureOnce(servers[index]!.name, started[index]!.port, servers[index]!.paths, method.connections, timing)
        const indexes = servers.map((_, index) => index)
        for (const index of indexes) await run(index, { ...batch, warmupSeconds: method.warmupSeconds })
        const runs: Measurement[][] = servers.map(() => [])
        for (let round = 0; round < interleavedRounds; round++) {
            const shift = Math.floor(round / 2) % servers.length
            const order = [...indexes.slice(shift), ...indexes.slice(0, shift)]
            for (const index of round % 2 === 0 ? order : order.reverse()) runs[index]!.push(await run(index, batch))
        }
        return runs
    } finally {
        await Promise.all(started.map((server) => server.stop()))
    }
}

/** The median of a figure's ratio between two servers, round by round. */
function medianRatio(over: readonly Measurement[], under: readonly Measurement[], pick: (run: Measurement) => number): number {
    const ratios = over.map((run, round) => pick(run) / pick(under[round]!)).sort((a, b) => a - b)
    return ratios[Math.floor(ratios.length / 2)]!
}

function report(result: Measurement): void {
    console.log(
        `${result.scenario}: ${result.requestsPerSecond.toLocaleString('en')} req/s, p50 ${result.latencyP50} ms, p99 ${result.latencyP99} ms, ${result.errors} errors`,
    )
}

/** Writes a benchmark's result to results/<name>.json. */
function writeResult(name: string, result: object): void {
    writeFileSync(join(directory, 'results', `${name}.json`), `${JSON.stringify(result, null, 4)}\n`)
}

async function scopeBenchmark() {
    // The cost bench:check gates: measured in one process, where a busy machine slows both halves of a pair alike.
    const child = spawnSync(process.execPath, [join(directory, 'http', 'scope-cost.ts')], { encoding: 'utf8' })
    if (child.status !== 0) throw new Error(`http/scope-cost.ts failed: ${child.stderr}`)
    const inProcess = JSON.parse(child.stdout) as {
        reads: Record<number, { withoutMicroseconds: number; withinMicroseconds: number; microsecondsPerRequest: number }>
    }
    for (const [reads, cost] of Object.entries(inProcess.reads)) {
        console.log(
            `in one process, ${reads} reads: ${cost.withoutMicroseconds} µs a request without the scope, ${cost.withinMicroseconds} µs within it; it adds ${cost.microsecondsPerRequest} µs`,
        )
    }
    const results: Measurement[] = []
    /**
     * What the scope costs: the throughput the scoped server loses against the same server without it, in percent, and
     * the time it adds to each request, in microseconds (one over the throughput is a request's share of the server).
     */
    const cost = async (baseline: Scenario, scoped: Scenario) => {
        const measured = await compare(
            [baseline, scoped].map((scenario) => ({ name: scenario.name, paths: ['/'], start: () => start(scenario) })),
        )
        for (const measurement of measured) {
            results.push(measurement)
            report(measurement)
        }
        const [without, within] = [measured[0]!.requestsPerSecond, measured[1]!.requestsPerSecond]
        return {
            throughputLostPercent: Math.round((1 - within / without) * 1000) / 10,
            microsecondsPerRequest: Math.round((1 / within - 1 / without) * 1e9) / 1000,
        }
    }
    const db = (database: number) => ['--db', String(database)]
    const suffix = (database: number) => (database ? ', 1 ms database call' : '')
    const runOnly = async (database: number) =>
        cost(
            { name: `bare node:http${suffix(database)}`, args: db(database) },
            { name: `one AsyncLocalStorage.run per request${suffix(database)}`, args: ['--scope', 'run', ...db(database)] },
        )
    const reading = async (reads: number, database: number) =>
        cost(
            { name: `${reads} awaited helper calls, no scope${suffix(database)}`, args: ['--reads', String(reads), ...db(database)] },
            {
                name: `${reads} awaited helper calls reading the scope${suffix(database)}`,
                args: ['--scope', 'run', '--reads', String(reads), ...db(database)],
            },
        )
    type Cost = Awaited<ReturnType<typeof cost>>
    const overhead = {
        runOnly: await runOnly(0),
        runOnlyWithDatabase: await runOnly(1),
        reads: {} as Record<number, { withoutDatabase: Cost; withDatabase: Cost }>,
    }
    for (const reads of [5, 20, 50]) {
        overhead.reads[reads] = { withoutDatabase: await reading(reads, 0), withDatabase: await reading(reads, 1) }
    }
    const result = {
        benchmark: 'scope',
        measured: new Date().toISOString().slice(0, 10),
        machine: machine(),
        method: { ...method, loadGenerator },
        note: 'inProcess is what the scope adds to a request, in microseconds, measured in one process (http/scope-cost.ts): the median difference between batches of requests run within the scope and without it, in alternating order; bench:check gates it. overhead is the same over HTTP, against the same server without the scope, loaded in turn with it: the throughput lost, in percent, and the time added to each request, in microseconds. Those pairs are for reading, not gating: two servers loaded one after the other see different machine load, and the 1 ms database call is a timer whose batching adds its own noise. Negative numbers are noise.',
        inProcess,
        overhead,
        results,
    }
    writeResult('scope', result)
    console.log(`\nScope cost over HTTP: ${JSON.stringify(overhead)}`)
}

/** What a result file of the overhead benchmark says, as bench:check and a later run against it read it. */
interface OverheadResult {
    measured: string
    machine: { cpu: string }
    latencyRatioP50: number
    results: { requestsPerSecond: number; errors: number }[]
    base?: {
        commit: string
        latencyRatioP50: number
        changeP50: number
        recorded: { latencyRatioP50: number; measured: string; cpu: string } | null
        projectedLatencyRatioP50: number | null
    }
}

/**
 * The request overhead: http/app.ts against bare node:http, interleaved, the ratio taken round by round. The ratio
 * depends on the machine: the same code measures 2.2x to 3.8x on the CPUs of GitHub's runners. So with BENCH_BASE (CI
 * sets it to a checkout of the commit a change is based on), the base's http/app.ts on its own framework runs in the
 * same rounds, and the change is measured as this checkout's p50 over the base's, which holds from one machine to the
 * next. bench:check then judges the budget by the base's recorded figure, from the machine it was recorded on, scaled
 * by that change.
 */
async function overheadBenchmark() {
    const base = process.env.BENCH_BASE ? resolve(process.env.BENCH_BASE) : null
    const commit = (folder: string) => spawnSync('git', ['-C', folder, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).stdout.trim()
    const paths = ['/api/greetings']
    const servers: Compared[] = [
        { name: 'bare node:http, JSON', paths: ['/'], start: () => start({ name: 'bare', args: [] }) },
        {
            name: 'http/app.ts GET /api/greetings through the full stack',
            paths,
            start: () => serve('http/app.ts', productionEnv),
        },
    ]
    if (base !== null) {
        servers.push({
            name: `the same at the base commit, ${commit(base)}`,
            paths,
            start: () => serve(join(base, 'benchmarks', 'http', 'app.ts'), productionEnv),
        })
    }
    const [bareRuns, frameworkRuns, baseRuns] = (await interleave(servers)) as [Measurement[], Measurement[], Measurement[]?]
    const p50 = (run: Measurement) => run.latencyP50
    const hundredths = (value: number) => Math.round(value * 100) / 100
    const results = [bareRuns, frameworkRuns, ...(baseRuns === undefined ? [] : [baseRuns])].map(median)
    for (const result of results) report(result)
    const ratio = hundredths(medianRatio(frameworkRuns, bareRuns, p50))
    const result: OverheadResult & Record<string, unknown> = {
        benchmark: 'request overhead',
        measured: new Date().toISOString().slice(0, 10),
        machine: machine(),
        method: {
            ...method,
            batch: { ...batch, rounds: interleavedRounds },
            loadGenerator,
            notes: 'APP_ENV=production, LOG_CHANNEL=null; global middleware: securityHeaders, trustHosts, cors, maintenance, spoofMethod. The servers run in interleaved one-second batches; each ratio is the median of the ratios within each round.',
        },
        latencyRatioP50: ratio,
        throughputShare: Math.round(medianRatio(frameworkRuns, bareRuns, (run) => run.requestsPerSecond) * 1000) / 10,
        results,
    }
    console.log(
        `\nThe framework's p50 latency is ${ratio}x bare node:http's on this machine (${result.machine.cpu}); its throughput is ${result.throughputShare}% of bare.`,
    )
    if (base !== null && baseRuns !== undefined) {
        const file = join(base, 'benchmarks', 'results', 'request-overhead.json')
        const recorded = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as OverheadResult) : null
        const change = medianRatio(frameworkRuns, baseRuns, p50)
        result.base = {
            commit: commit(base),
            latencyRatioP50: hundredths(medianRatio(baseRuns, bareRuns, p50)),
            changeP50: Math.round(change * 1000) / 1000,
            recorded:
                recorded === null
                    ? null
                    : { latencyRatioP50: recorded.latencyRatioP50, measured: recorded.measured, cpu: recorded.machine.cpu },
            projectedLatencyRatioP50: recorded === null ? null : hundredths(recorded.latencyRatioP50 * change),
        }
        console.log(
            `Against the base commit ${result.base.commit} (${result.base.latencyRatioP50}x bare here), its p50 is ${result.base.changeP50}x the base's.`,
        )
    }
    writeResult('request-overhead', result)
}

function postgresUrl(): string {
    return process.env.BENCH_POSTGRES_URL ?? process.env.TEST_POSTGRES_URL ?? 'postgres://mimar:mimar@127.0.0.1:55432/mimar_test'
}

async function databaseBenchmark() {
    const url = postgresUrl()
    await seed(url)
    try {
        const paths = ['/api/posts']
        const [bare, framework] = await compare([
            {
                name: 'hand-written pg handler, GET /api/posts',
                paths,
                start: () => startProcess([join(directory, 'database', 'bare.ts')], /listening (\d+)/, { DATABASE_URL: url }),
            },
            {
                name: 'database/app.ts GET /api/posts through the full stack',
                paths,
                start: () => serve('database/app.ts', { ...productionEnv, DATABASE_URL: url }),
            },
        ])
        for (const result of [bare!, framework!]) report(result)
        const result = {
            benchmark: 'database request',
            measured: new Date().toISOString().slice(0, 10),
            machine: machine(),
            method: {
                ...method,
                loadGenerator,
                notes: 'PostgreSQL on the same machine; 10 authors, 200 posts; GET /api/posts returns the latest 20 with their author (two queries); pools of 10 connections; APP_ENV=production, LOG_CHANNEL=null',
            },
            latencyRatioP50: Math.round((framework!.latencyP50 / bare!.latencyP50) * 100) / 100,
            throughputShare: Math.round((framework!.requestsPerSecond / bare!.requestsPerSecond) * 1000) / 10,
            results: [bare, framework],
        }
        writeResult('database-request', result)
        console.log(`\nThe framework's throughput is ${result.throughputShare}% of the hand-written handler's.`)
    } finally {
        await unseed(url)
    }
}

/** The built package must exist for the benchmarks that measure what an application loads. */
function built(command: string): boolean {
    if (existsSync(join(directory, '..', 'dist', 'index.js'))) return true
    console.error(`pnpm bench ${command} measures the built package: run pnpm build first.`)
    process.exitCode = 1
    return false
}

const megabytes = (bytes: number) => Math.round((bytes / 1024 ** 2) * 10) / 10

function summary(values: readonly number[]) {
    const sorted = [...values].sort((a, b) => a - b)
    const round = (value: number) => Math.round(value * 10) / 10
    return {
        median: round(sorted[Math.floor(sorted.length / 2)]!),
        min: round(sorted[0]!),
        max: round(sorted.at(-1)!),
        runs: sorted.length,
    }
}

async function bootBenchmark() {
    if (!built('boot')) return
    const app = join(directory, 'database', 'app.ts')
    // The application connects to its database on the first query, which a boot never makes.
    const env = { ...productionEnv, DATABASE_URL: 'postgres://mimar:mimar@127.0.0.1:5432/unused' }
    const command = (name: string) => {
        const done = spawnSync(process.execPath, [app, name], { env: { PATH: process.env.PATH ?? '', ...env }, encoding: 'utf8' })
        if (done.status !== 0) throw new Error(`${name} failed: ${done.stdout}${done.stderr}`)
    }
    const runs = 10
    const sample = async () => {
        const times: number[] = []
        for (let run = -2; run < runs; run++) {
            const from = performance.now()
            const server = await serve('database/app.ts', env, { built: true })
            const elapsed = performance.now() - from
            await server.stop()
            if (run >= 0) times.push(elapsed)
        }
        return summary(times)
    }
    command('optimize:clear')
    const discovery = await sample()
    command('optimize')
    let manifest: ReturnType<typeof summary>
    try {
        manifest = await sample()
    } finally {
        command('optimize:clear')
        rmSync(join(directory, 'database', 'bootstrap'), { recursive: true, force: true })
    }
    console.log(`Cold boot with discovery: median ${discovery.median} ms; with the optimize manifest: median ${manifest.median} ms`)
    writeResult('cold-boot', {
        benchmark: 'cold boot',
        measured: new Date().toISOString().slice(0, 10),
        machine: machine(),
        method: {
            runs,
            warmups: 2,
            notes: 'database/app.ts on the built package (dist), as an application loads it; the time from spawning `node app.ts serve` to the line it prints when it listens; APP_ENV=production. The application has no files to discover, so the manifest saves little here.',
        },
        discovery,
        manifest,
    })
}

async function memoryBenchmark() {
    if (!built('memory')) return
    const url = postgresUrl()
    await seed(url)
    const server = await serve('database/app.ts', { ...productionEnv, DATABASE_URL: url }, { built: true, probe: true })
    try {
        const paths = ['/api/posts']
        const idle = await server.memory()
        const requests = (count: number) =>
            load({ port: server.port, paths, connections: method.connections, warmupSeconds: 0, durationSeconds: 0, requests: count })
        const warmup = await requests(1_000)
        const warmed = await server.memory()
        const loaded = await requests(100_000)
        const after = await server.memory()
        const growth = (from: number, to: number) => Math.round(((to - from) / from) * 1000) / 10
        const figures = (usage: NodeJS.MemoryUsage) => ({
            rssMegabytes: megabytes(usage.rss),
            heapUsedMegabytes: megabytes(usage.heapUsed),
            externalMegabytes: megabytes(usage.external),
        })
        const result = {
            benchmark: 'memory',
            measured: new Date().toISOString().slice(0, 10),
            machine: machine(),
            method: {
                connections: method.connections,
                loadGenerator,
                notes: 'database/app.ts on the built package with PostgreSQL; memory after a full garbage collection: idle after boot, after 1,000 requests that warm it (route pipelines, pooled connections), and after 100,000 more. Growth compares the last two.',
            },
            idle: figures(idle),
            warmed: figures(warmed),
            after100kRequests: figures(after),
            heapGrowthPercent: growth(warmed.heapUsed, after.heapUsed),
            rssGrowthPercent: growth(warmed.rss, after.rss),
            errors: warmup.errors + loaded.errors,
        }
        console.log(
            `Memory: idle ${result.idle.rssMegabytes} MB RSS (${result.idle.heapUsedMegabytes} MB heap); over 100,000 requests the heap grew ${result.heapGrowthPercent}% and RSS ${result.rssGrowthPercent}%`,
        )
        writeResult('memory', result)
    } finally {
        await server.stop()
        await unseed(url)
    }
}

/**
 * The requests of Laravel's k6 script, in its proportions: half the latest page of the feed, a fifth the next page, a
 * tenth the previous one, and a fifth single chirps (four in five of them among the newest 20 ids, the rest among the
 * 100 on the first two pages).
 */
function laravelRequests(): string[] {
    const paths: string[] = []
    let detail = 0
    for (let index = 0; index < 100; index++) {
        const slot = index % 10
        if (slot < 5) paths.push('/api/v1/chirps')
        else if (slot < 7) paths.push('/api/v1/chirps?page=2')
        else if (slot < 8) paths.push('/api/v1/chirps?page=1')
        else {
            paths.push(`/api/v1/chirps/${200 - (detail % 5 < 4 ? detail % 20 : detail % 100)}`)
            detail++
        }
    }
    return paths
}

async function laravelBenchmark() {
    const url = process.env.BENCH_MYSQL_URL ?? process.env.TEST_MYSQL_URL ?? 'mysql://mimar:mimar@127.0.0.1:53306/mimar_test'
    await seedChirps(url)
    const server = await serve('laravel/app.ts', { ...productionEnv, DATABASE_URL: url }, { probe: true })
    try {
        // As the k6 script's preflight: both pages of the feed hold 50 chirps, each with its author.
        for (const page of [1, 2]) {
            const response = await fetch(`http://127.0.0.1:${server.port}/api/v1/chirps?page=${page}`)
            const body = (await response.json()) as { data: { author: { id: number } | null }[] }
            if (body.data.length !== 50 || body.data.some((chirp) => chirp.author === null)) {
                throw new Error(`Page ${page} of the feed is not 50 chirps with their authors.`)
            }
        }
        const paths = laravelRequests()
        const runs: Measurement[] = []
        for (let round = 0; round < method.rounds; round++)
            runs.push(await measureOnce('laravel/app.ts, 50 connections', server.port, paths))
        const loaded = median(runs)
        const single = await measureOnce('laravel/app.ts, 1 connection', server.port, paths, 1)
        const memory = await server.memory()
        for (const result of [loaded, single]) report(result)
        writeResult('laravel', {
            benchmark: "Laravel's public benchmark application",
            measured: new Date().toISOString().slice(0, 10),
            machine: machine(),
            method: {
                ...method,
                loadGenerator,
                requests: '50% GET /api/v1/chirps, 20% ?page=2, 10% ?page=1, 20% GET /api/v1/chirps/{id}, as in the k6 script',
                notes: "MySQL on the same machine; 10 authors, 200 chirps; the feed is paginate(50) by id, newest first, with each author; one process; responses not compressed. Closed loop at most 50 requests in flight, not k6's rising arrival rate.",
            },
            loaded,
            oneConnection: single,
            rssMegabytesAfter: megabytes(memory.rss),
        })
    } finally {
        await server.stop()
        await unseedChirps(url)
    }
}

/** The WebSocket benchmark's sizes. */
const sockets = { idle: 10_000, subscribers: 1_000, events: 50, burst: 200, openAtOnce: 100, waitSeconds: 15 }

interface WebSocketServerProcess {
    readonly port: number
    /** The server's memory after a garbage collection, in bytes. */
    memory(): Promise<{ rss: number; heapUsed: number; external: number }>
    stop(): Promise<void>
}

async function startWebSocketServer(args: string[] = []): Promise<WebSocketServerProcess> {
    const child = spawn(
        process.execPath,
        ['--expose-gc', '--conditions=mimar-source', join(directory, 'websockets', 'server.ts'), ...args],
        { stdio: ['ignore', 'pipe', 'inherit', 'ipc'], env: { PATH: process.env.PATH ?? '' } },
    )
    let output = ''
    const port = await new Promise<number>((resolve, reject) => {
        child.once('error', reject)
        child.once('exit', () => reject(new Error(`The WebSocket server exited before it was ready: ${output}`)))
        child.stdout!.on('data', (chunk: Buffer) => {
            output += chunk.toString()
            const match = /listening (\d+)/.exec(output)
            if (match) resolve(Number(match[1]))
        })
    })
    return {
        port,
        memory: () =>
            new Promise((resolve) => {
                child.once('message', (message) => resolve(message as { rss: number; heapUsed: number; external: number }))
                child.send('memory')
            }),
        stop: () =>
            new Promise<void>((resolve) => {
                if (child.exitCode !== null) return resolve()
                child.once('exit', () => resolve())
                child.disconnect()
            }),
    }
}

/** Opens a connection to the application `bench`, and resolves once the server says it is established. */
function openSocket(port: number): Promise<WebSocket> {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/app/bench-key?protocol=7&client=js&version=8.4.0&flash=false`)
    return new Promise((resolve, reject) => {
        socket.once('error', reject)
        socket.once('message', () => {
            socket.off('error', reject)
            socket.on('error', () => {})
            resolve(socket)
        })
    })
}

/** Opens `count` connections, a batch at a time, so the handshakes stay within the system's listen backlog. */
async function openSockets(port: number, count: number): Promise<WebSocket[]> {
    const opened: WebSocket[] = []
    // A handshake refused when the backlog is full anyway is tried again.
    const open = async (tries = 3): Promise<WebSocket> => {
        try {
            return await openSocket(port)
        } catch (error) {
            if (tries <= 1) throw error
            await new Promise((resolve) => setTimeout(resolve, 50))
            return open(tries - 1)
        }
    }
    for (let start = 0; start < count; start += sockets.openAtOnce) {
        const size = Math.min(sockets.openAtOnce, count - start)
        opened.push(...(await Promise.all(Array.from({ length: size }, () => open()))))
    }
    return opened
}

function subscribe(socket: WebSocket, channel: string): Promise<void> {
    return new Promise((resolve) => {
        const answer = (raw: unknown) => {
            if (!String(raw).includes('pusher_internal:subscription_succeeded')) return
            socket.off('message', answer)
            resolve()
        }
        socket.on('message', answer)
        socket.send(JSON.stringify({ event: 'pusher:subscribe', data: { auth: '', channel } }))
    })
}

/** Publishes an event through the signed HTTP API, as the application's broadcaster does. */
async function publish(port: number, name: string, channel: string, data: string): Promise<void> {
    const body = JSON.stringify({ name, channel, data })
    const path = '/apps/bench/events'
    const params = new URLSearchParams({
        auth_key: 'bench-key',
        auth_timestamp: String(Math.floor(Date.now() / 1000)),
        auth_version: '1.0',
        body_md5: createHash('md5').update(body).digest('hex'),
    })
    params.sort()
    params.set('auth_signature', createHmac('sha256', 'bench-secret').update(`POST\n${path}\n${params.toString()}`).digest('hex'))
    const response = await fetch(`http://127.0.0.1:${port}${path}?${params}`, {
        method: 'POST',
        body,
        headers: { 'content-type': 'application/json' },
    })
    if (!response.ok) throw new Error(`Publishing failed with ${response.status}: ${await response.text()}`)
    await response.text()
}

function percentile(sorted: readonly number[], share: number): number {
    if (sorted.length === 0) return 0
    return Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))]! * 100) / 100
}

function latencies(values: number[]) {
    const sorted = [...values].sort((a, b) => a - b)
    return { latencyP50: percentile(sorted, 0.5), latencyP99: percentile(sorted, 0.99), latencyMax: percentile(sorted, 1) }
}

/**
 * Fans events out to `subscribers` (each with its group's name), published through the server at `port`: first one
 * at a time, each timed from just before its request to its arrival at every subscriber; then a burst, sent back to
 * back, for the deliveries per second.
 */
async function fanOut(port: number, subscribers: readonly { socket: WebSocket; group: string }[], channel: string) {
    const arrivals = new Map<number, { at: number; group: string }[]>()
    let waiting: { event: number; resolve: () => void } | null = null
    let expected = subscribers.length
    for (const { socket, group } of subscribers) {
        socket.on('message', (raw) => {
            const text = String(raw)
            if (!text.includes('"event":"tick"')) return
            const event = (JSON.parse((JSON.parse(text) as { data: string }).data) as { n: number }).n
            const list = arrivals.get(event) ?? []
            list.push({ at: performance.now(), group })
            arrivals.set(event, list)
            if (waiting !== null && list.length === expected && (waiting.event === event || waiting.event === -1)) waiting.resolve()
        })
    }
    const settle = (event: number, check: () => boolean) =>
        new Promise<void>((resolve) => {
            if (check()) return resolve()
            const timer = setTimeout(resolve, sockets.waitSeconds * 1000)
            waiting = {
                event,
                resolve: () => {
                    if (!check()) return
                    clearTimeout(timer)
                    resolve()
                },
            }
        })

    const sent = new Map<number, number>()
    for (let event = 0; event < sockets.events; event++) {
        sent.set(event, performance.now())
        await publish(port, 'tick', channel, JSON.stringify({ n: event }))
        await settle(event, () => (arrivals.get(event)?.length ?? 0) === expected)
        waiting = null
    }
    const timed = [...arrivals.entries()].filter(([event]) => event < sockets.events)
    const byGroup = new Map<string, number[]>()
    for (const [event, list] of timed) {
        for (const { at, group } of list) {
            const values = byGroup.get(group) ?? []
            values.push(at - sent.get(event)!)
            byGroup.set(group, values)
        }
    }
    const all = [...byGroup.values()].flat()

    // The burst: every event sent before any is waited for.
    expected = subscribers.length
    const first = performance.now()
    const burst = Array.from({ length: sockets.burst }, (_, index) => sockets.events + index)
    for (const event of burst) await publish(port, 'tick', channel, JSON.stringify({ n: event }))
    const delivered = () => burst.reduce((total, event) => total + (arrivals.get(event)?.length ?? 0), 0)
    await settle(-1, () => delivered() === burst.length * subscribers.length)
    waiting = null
    let last = first
    for (const event of burst) for (const arrival of arrivals.get(event) ?? []) last = Math.max(last, arrival.at)
    return {
        subscribers: subscribers.length,
        events: sockets.events,
        deliveries: all.length,
        lost: sockets.events * subscribers.length - all.length,
        ...latencies(all),
        ...(byGroup.size > 1 ? { byProcess: Object.fromEntries([...byGroup].map(([group, values]) => [group, latencies(values)])) } : {}),
        burst: {
            events: sockets.burst,
            deliveries: delivered(),
            lost: burst.length * subscribers.length - delivered(),
            deliveriesPerSecond: Math.round(delivered() / ((last - first) / 1000)),
        },
    }
}

async function websocketsBenchmark() {
    const megabytes = (bytes: number) => Math.round((bytes / 1024 ** 2) * 10) / 10

    // One process: memory with the idle connections, then events fanned out to some of them while all stay open.
    const alone = await startWebSocketServer()
    let idle: Record<string, number>
    let single: Awaited<ReturnType<typeof fanOut>>
    try {
        const before = await alone.memory()
        const started = performance.now()
        const opened = await openSockets(alone.port, sockets.idle)
        const seconds = Math.round((performance.now() - started) / 10) / 100
        const after = await alone.memory()
        idle = {
            connections: opened.length,
            secondsToConnect: seconds,
            rssMegabytesBefore: megabytes(before.rss),
            rssMegabytesAfter: megabytes(after.rss),
            heapMegabytesBefore: megabytes(before.heapUsed),
            heapMegabytesAfter: megabytes(after.heapUsed),
            kilobytesPerConnection: Math.round(((after.rss - before.rss) / opened.length / 1024) * 10) / 10,
            heapKilobytesPerConnection: Math.round(((after.heapUsed - before.heapUsed) / opened.length / 1024) * 10) / 10,
        }
        console.log(
            `${opened.length.toLocaleString('en')} idle connections in ${seconds} s: ${idle.rssMegabytesBefore} → ${idle.rssMegabytesAfter} MB RSS, ${idle.kilobytesPerConnection} KB each (heap ${idle.heapKilobytesPerConnection} KB)`,
        )
        const subscribers = opened.slice(0, sockets.subscribers)
        await Promise.all(subscribers.map((socket) => subscribe(socket, 'news')))
        single = await fanOut(
            alone.port,
            subscribers.map((socket) => ({ socket, group: 'one' })),
            'news',
        )
        console.log(
            `One process, ${single.subscribers} subscribers among ${opened.length.toLocaleString('en')} connections: p50 ${single.latencyP50} ms, p99 ${single.latencyP99} ms, max ${single.latencyMax} ms; burst ${single.burst.deliveriesPerSecond.toLocaleString('en')} deliveries/s; ${single.lost + single.burst.lost} lost`,
        )
    } finally {
        // The server closes the connections, so the waits that follow a closed TCP connection keep its ports, not
        // the client's, which the next scenario needs.
        await alone.stop()
    }

    // Two processes through Redis: half the subscribers on each, every event published to the first.
    const url = process.env.BENCH_REDIS_URL ?? process.env.TEST_REDIS_URL ?? 'redis://127.0.0.1:56379'
    const channel = `mimar-bench-reverb-${randomUUID()}`
    const redis = createClient({ url, socket: { connectTimeout: 2000, reconnectStrategy: false } })
    redis.on('error', () => {})
    let scaled: Record<string, unknown>
    try {
        await redis.connect()
    } catch {
        scaled = { skipped: 'Redis was not reachable at BENCH_REDIS_URL or TEST_REDIS_URL.' }
        console.log('Two processes through Redis: skipped, no Redis.')
    }
    if (redis.isOpen) {
        const first = await startWebSocketServer(['--redis', url, '--channel', channel])
        const second = await startWebSocketServer(['--redis', url, '--channel', channel])
        try {
            const half = sockets.subscribers / 2
            const near = await openSockets(first.port, half)
            const far = await openSockets(second.port, half)
            await Promise.all([...near, ...far].map((socket) => subscribe(socket, 'news')))
            const result = await fanOut(
                first.port,
                [
                    ...near.map((socket) => ({ socket, group: 'same process' })),
                    ...far.map((socket) => ({ socket, group: 'other process' })),
                ],
                'news',
            )
            scaled = result
            console.log(
                `Two processes through Redis, ${result.subscribers} subscribers: p50 ${result.latencyP50} ms, p99 ${result.latencyP99} ms, max ${result.latencyMax} ms; burst ${result.burst.deliveriesPerSecond.toLocaleString('en')} deliveries/s; ${result.lost + result.burst.lost} lost`,
            )
        } finally {
            await Promise.all([first.stop(), second.stop()])
            for await (const keys of redis.scanIterator({ MATCH: `${channel}*`, COUNT: 1000 })) if (keys.length > 0) await redis.del(keys)
            await redis.close()
        }
    }

    const result = {
        benchmark: 'websockets',
        measured: new Date().toISOString().slice(0, 10),
        machine: machine(),
        method: {
            idleConnections: sockets.idle,
            subscribers: sockets.subscribers,
            events: sockets.events,
            burstEvents: sockets.burst,
            loadGenerator: 'ws 8 clients in the harness process, same machine; the server in its own process',
            notes: 'Each event is published through the signed HTTP API and timed from just before the request to its arrival at each subscriber, one event at a time; the burst sends every event before waiting for any. The subscribers are among the idle connections, which stay open throughout. Memory is the server process after a garbage collection. Redis on the same machine.',
        },
        idle: idle!,
        fanOut: [
            { scenario: 'one process', ...single! },
            { scenario: 'two processes through Redis, published to the first', ...scaled! },
        ],
    }
    writeResult('websockets', result)
}

interface Budgets {
    requestOverhead: { maxLatencyRatioP50: number; maxSlowdownPercent: number; tolerancePercent: number }
    scope: { maxShareOfFrameworkOverheadPercent: number; tolerancePercent: number }
    databaseRequest: { minThroughputSharePercent: number; tolerancePercent: number }
    coldBoot: { maxManifestMilliseconds: number; tolerancePercent: number }
    memory: { maxIdleMegabytes: number; maxHeapGrowthPercent: number; tolerancePercent: number }
}

/** Checks the results in results/ against budgets.json: the recorded ones, or those a CI run has just written. */
function check() {
    const budgets = JSON.parse(readFileSync(join(directory, 'budgets.json'), 'utf8')) as Budgets
    let failed = false
    const fail = (message: string) => {
        console.error(`bench:check: ${message}`)
        failed = true
    }
    const read = <T>(name: string, command: string): T | null => {
        const file = join(directory, 'results', `${name}.json`)
        if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8')) as T
        fail(`results/${name}.json is missing; run pnpm bench ${command}.`)
        return null
    }
    /** A figure against its limit: at most (`max`) or at least (`min`) the limit, with room for noise past it. */
    const gate = (label: string, value: number, limit: number, direction: 'max' | 'min', tolerancePercent: number, unit = '') => {
        const room = (limit * tolerancePercent) / 100
        const shown = `${label} is ${value}${unit}; the budget is ${direction === 'max' ? 'at most' : 'at least'} ${limit}${unit}`
        if (direction === 'max' ? value <= limit : value >= limit) console.log(`bench:check: ${shown}.`)
        else if (direction === 'max' ? value <= limit + room : value >= limit - room) {
            console.warn(`bench:check: ${shown}, which it misses within its ${tolerancePercent}% tolerance.`)
        } else fail(`${shown}, beyond its ${tolerancePercent}% tolerance.`)
    }
    const clean = (name: string, errors: number) => {
        if (errors > 0) fail(`the ${name} run had ${errors} failed requests; run it again.`)
    }

    const overhead = read<OverheadResult>('request-overhead', 'overhead')
    if (overhead !== null) {
        clean(
            'request-overhead',
            overhead.results.reduce((sum, result) => sum + result.errors, 0),
        )
        const { maxLatencyRatioP50, maxSlowdownPercent, tolerancePercent } = budgets.requestOverhead
        const base = overhead.base
        if (base === undefined) {
            gate(
                "the framework's p50 latency over bare node:http's",
                overhead.latencyRatioP50,
                maxLatencyRatioP50,
                'max',
                tolerancePercent,
                'x',
            )
        } else {
            // Measured against the base commit: the ratio on this machine depends on its CPU, the change does not.
            console.log(
                `bench:check: on this machine (${overhead.machine.cpu}) the framework's p50 latency is ${overhead.latencyRatioP50}x bare node:http's, and ${base.latencyRatioP50}x at the base commit ${base.commit}; the budget is judged by the change.`,
            )
            gate(
                `the change's effect on the framework's p50 latency, against the base commit ${base.commit} on the same machine,`,
                Math.round((base.changeP50 - 1) * 1000) / 10,
                maxSlowdownPercent,
                'max',
                tolerancePercent,
                '%',
            )
            if (base.recorded === null || base.projectedLatencyRatioP50 === null) {
                console.warn(`bench:check: the base commit ${base.commit} has no recorded request overhead to judge the 3x budget by.`)
            } else {
                gate(
                    `the framework's p50 latency over bare node:http's on the machine of the base's recorded figure (${base.recorded.latencyRatioP50}x on ${base.recorded.cpu}, times this change's ${base.changeP50})`,
                    base.projectedLatencyRatioP50,
                    maxLatencyRatioP50,
                    'max',
                    tolerancePercent,
                    'x',
                )
            }
        }
    }
    const scope = read<{ inProcess: { reads: Record<string, { microsecondsPerRequest: number }> } }>('scope', 'scope')
    if (scope !== null && overhead !== null) {
        // The framework's share of a request: the time it adds to each one over bare node:http, from the same machine.
        const [bare, framework] = overhead.results.map((result) => result.requestsPerSecond)
        const frameworkMicroseconds = (1 / framework! - 1 / bare!) * 1e6
        const worst = Math.max(...Object.values(scope.inProcess.reads).map((cost) => cost.microsecondsPerRequest))
        const { maxShareOfFrameworkOverheadPercent, tolerancePercent } = budgets.scope
        gate(
            `the time the scope adds to a request (${worst} µs, read up to 50 times), as a share of the time the framework adds (${Math.round(frameworkMicroseconds * 100) / 100} µs),`,
            Math.round((worst / frameworkMicroseconds) * 1000) / 10,
            maxShareOfFrameworkOverheadPercent,
            'max',
            tolerancePercent,
            '%',
        )
    }
    const database = read<{ throughputShare: number; results: { errors: number }[] }>('database-request', 'database')
    if (database !== null) {
        clean(
            'database-request',
            database.results.reduce((sum, result) => sum + result.errors, 0),
        )
        const { minThroughputSharePercent, tolerancePercent } = budgets.databaseRequest
        gate(
            "a database-backed request's throughput, as a share of a hand-written pg handler's",
            database.throughputShare,
            minThroughputSharePercent,
            'min',
            tolerancePercent,
            '%',
        )
    }
    const boot = read<{ manifest: { median: number } }>('cold-boot', 'boot')
    if (boot !== null) {
        const { maxManifestMilliseconds, tolerancePercent } = budgets.coldBoot
        gate('the cold boot with the optimize manifest', boot.manifest.median, maxManifestMilliseconds, 'max', tolerancePercent, ' ms')
    }
    const memory = read<{ idle: { rssMegabytes: number }; heapGrowthPercent: number; errors: number }>('memory', 'memory')
    if (memory !== null) {
        clean('memory', memory.errors)
        const { maxIdleMegabytes, maxHeapGrowthPercent, tolerancePercent } = budgets.memory
        gate('the resident memory idle after boot', memory.idle.rssMegabytes, maxIdleMegabytes, 'max', tolerancePercent, ' MB')
        gate('the heap growth over 100,000 requests', memory.heapGrowthPercent, maxHeapGrowthPercent, 'max', tolerancePercent, '%')
    }
    const websocketsFile = join(directory, 'results', 'websockets.json')
    if (existsSync(websocketsFile)) {
        const websockets = JSON.parse(readFileSync(websocketsFile, 'utf8')) as {
            fanOut: { scenario: string; lost?: number; latencyP99?: number; burst?: { lost: number } }[]
        }
        const lossy = websockets.fanOut.filter((result) => (result.lost ?? 0) + (result.burst?.lost ?? 0) > 0)
        if (lossy.length > 0)
            fail(`the recorded websockets run lost events (${lossy.map((result) => result.scenario).join('; ')}); run it again.`)
        else
            console.log(
                `bench:check: the WebSocket server delivered every event (p99 ${websockets.fanOut[0]?.latencyP99} ms from one process).`,
            )
    }
    if (failed) process.exitCode = 1
}

const name = process.argv[2]
if (name === '--check') check()
else if (name === 'scope') await scopeBenchmark()
else if (name === 'overhead') await overheadBenchmark()
else if (name === 'database') await databaseBenchmark()
else if (name === 'boot') await bootBenchmark()
else if (name === 'memory') await memoryBenchmark()
else if (name === 'laravel') await laravelBenchmark()
else if (name === 'websockets') await websocketsBenchmark()
else {
    console.error('Usage: pnpm bench scope | overhead | database | boot | memory | laravel | websockets, or pnpm bench:check')
    process.exitCode = 2
}
