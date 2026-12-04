// The benchmark harness. One fixed methodology for every HTTP benchmark:
//
//   - the server runs in its own process; the load generator (autocannon) in this one;
//   - a warm-up run, then a measured run, with fixed connection count and duration;
//   - every result records the Node version, the machine and the methodology next to the numbers;
//   - results are compared only with results from the same machine.
//
//   pnpm bench scope            run the scope-overhead benchmark and write results/scope.json
//   pnpm bench overhead         the framework's request overhead (http/app.ts) against bare node:http
//   pnpm bench database         a post list from PostgreSQL (database/app.ts) against a hand-written pg handler;
//                               BENCH_POSTGRES_URL (or TEST_POSTGRES_URL) names the database, whose bench_* tables it
//                               makes and drops
//   pnpm bench:check            check the recorded results against budgets.json
import { spawn } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { cpus, totalmem } from 'node:os'
import { join } from 'node:path'
import autocannon from 'autocannon'
import { seed, unseed } from './database/seed.ts'

const method = { warmupSeconds: 3, durationSeconds: 10, connections: 50, pipelining: 1 }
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
    latencyAverage: number
    latencyP50: number
    latencyP99: number
    errors: number
}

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
    stop: () => Promise<void>
}

async function start(scenario: Scenario): Promise<Started> {
    return startProcess([join(directory, 'http', 'server.ts'), ...scenario.args], /listening (\d+)/)
}

async function startProcess(args: string[], ready: RegExp, env: Record<string, string> = {}): Promise<Started> {
    const child = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'inherit'], env: { PATH: process.env.PATH ?? '', ...env } })
    let output = ''
    const port = await new Promise<number>((resolve, reject) => {
        child.once('error', reject)
        child.once('exit', () => reject(new Error(`The server exited before it was ready: ${output}`)))
        child.stdout.on('data', (chunk: Buffer) => {
            output += chunk.toString()
            const match = ready.exec(output)
            if (match) resolve(Number(match[1]))
        })
    })
    return {
        port,
        stop: () =>
            new Promise<void>((resolve) => {
                child.once('exit', () => resolve())
                child.kill('SIGTERM')
            }),
    }
}

async function load(port: number, seconds: number, path = '/') {
    return autocannon({
        url: `http://127.0.0.1:${port}${path}`,
        connections: method.connections,
        pipelining: method.pipelining,
        duration: seconds,
    })
}

async function measure(scenario: Scenario, server?: Started): Promise<Measurement> {
    server ??= await start(scenario)
    try {
        await load(server.port, method.warmupSeconds, scenario.path)
        const result = await load(server.port, method.durationSeconds, scenario.path)
        return {
            scenario: scenario.name,
            requestsPerSecond: Math.round(result.requests.average),
            latencyAverage: Math.round(result.latency.average * 1000) / 1000,
            latencyP50: result.latency.p50,
            latencyP99: result.latency.p99,
            errors: result.errors + result.non2xx,
        }
    } finally {
        await server.stop()
    }
}

async function scopeBenchmark() {
    const scenarios: Scenario[] = []
    for (const database of [0, 1]) {
        const suffix = database ? ', 1 ms database call' : ''
        scenarios.push({ name: `bare node:http${suffix}`, args: ['--db', String(database)] })
        scenarios.push({ name: `one AsyncLocalStorage.run per request${suffix}`, args: ['--scope', 'run', '--db', String(database)] })
        for (const reads of [5, 20, 50]) {
            scenarios.push({
                name: `${reads} awaited helper calls, no scope${suffix}`,
                args: ['--reads', String(reads), '--db', String(database)],
            })
            scenarios.push({
                name: `${reads} awaited helper calls reading the scope${suffix}`,
                args: ['--scope', 'run', '--reads', String(reads), '--db', String(database)],
            })
        }
    }

    const results: Measurement[] = []
    for (const scenario of scenarios) {
        const measurement = await measure(scenario)
        results.push(measurement)
        console.log(
            `${measurement.scenario}: ${measurement.requestsPerSecond.toLocaleString('en')} req/s, p50 ${measurement.latencyP50} ms, p99 ${measurement.latencyP99} ms`,
        )
    }

    const rate = (name: string) => results.find((result) => result.scenario === name)!.requestsPerSecond
    const cost = (baseline: string, scoped: string) => Math.round((1 - rate(scoped) / rate(baseline)) * 1000) / 10
    const overhead = {
        runOnlyPercent: cost('bare node:http', 'one AsyncLocalStorage.run per request'),
        runOnlyWithDatabasePercent: cost('bare node:http, 1 ms database call', 'one AsyncLocalStorage.run per request, 1 ms database call'),
        reads: Object.fromEntries(
            [5, 20, 50].map((reads) => [
                reads,
                {
                    withoutDatabasePercent: cost(
                        `${reads} awaited helper calls, no scope`,
                        `${reads} awaited helper calls reading the scope`,
                    ),
                    withDatabasePercent: cost(
                        `${reads} awaited helper calls, no scope, 1 ms database call`,
                        `${reads} awaited helper calls reading the scope, 1 ms database call`,
                    ),
                },
            ]),
        ),
    }
    const report = {
        benchmark: 'scope',
        measured: new Date().toISOString().slice(0, 10),
        machine: machine(),
        method: { ...method, loadGenerator: 'autocannon 9, same machine, separate process' },
        note: 'Throughput lost to the scope, in percent, compared with the same server without it. Negative numbers are noise.',
        overhead,
        results,
    }
    writeFileSync(join(directory, 'results', 'scope.json'), `${JSON.stringify(report, null, 4)}\n`)
    console.log(`\nScope overhead (throughput lost): ${JSON.stringify(overhead)}`)
}

async function overheadBenchmark() {
    const bare = await measure({ name: 'bare node:http, JSON', args: [] })
    const hello = await measure(
        { name: 'http/app.ts GET /api/greetings through the full stack', args: [], path: '/api/greetings' },
        await startProcess(
            ['--conditions=mimar-source', join(directory, 'http', 'app.ts'), 'serve', '--port=0'],
            /at http:\/\/[^:]+:(\d+) /,
            productionEnv,
        ),
    )
    for (const result of [bare, hello]) {
        console.log(
            `${result.scenario}: ${result.requestsPerSecond.toLocaleString('en')} req/s, average ${result.latencyAverage} ms, p99 ${result.latencyP99} ms`,
        )
    }
    const ratio = Math.round((hello.latencyAverage / bare.latencyAverage) * 100) / 100
    const report = {
        benchmark: 'request overhead',
        measured: new Date().toISOString().slice(0, 10),
        machine: machine(),
        method: {
            ...method,
            loadGenerator: 'autocannon 9, same machine, separate process',
            notes: 'APP_ENV=production, LOG_CHANNEL=null; global middleware: securityHeaders, trustHosts, cors',
        },
        latencyRatio: ratio,
        throughputShare: Math.round((hello.requestsPerSecond / bare.requestsPerSecond) * 1000) / 10,
        results: [bare, hello],
    }
    writeFileSync(join(directory, 'results', 'request-overhead.json'), `${JSON.stringify(report, null, 4)}\n`)
    console.log(`\nThe framework's average latency is ${ratio}x bare node:http; its throughput is ${report.throughputShare}% of bare.`)
}

async function databaseBenchmark() {
    const url = process.env.BENCH_POSTGRES_URL ?? process.env.TEST_POSTGRES_URL ?? 'postgres://mimar:mimar@127.0.0.1:55432/mimar_test'
    await seed(url)
    try {
        const path = '/api/posts'
        const bare = await measure(
            { name: 'hand-written pg handler, GET /api/posts', args: [], path },
            await startProcess([join(directory, 'database', 'bare.ts')], /listening (\d+)/, { DATABASE_URL: url }),
        )
        const framework = await measure(
            { name: 'database/app.ts GET /api/posts through the full stack', args: [], path },
            await startProcess(
                ['--conditions=mimar-source', join(directory, 'database', 'app.ts'), 'serve', '--port=0'],
                /at http:\/\/[^:]+:(\d+) /,
                { ...productionEnv, DATABASE_URL: url },
            ),
        )
        for (const result of [bare, framework]) {
            console.log(
                `${result.scenario}: ${result.requestsPerSecond.toLocaleString('en')} req/s, average ${result.latencyAverage} ms, p99 ${result.latencyP99} ms, ${result.errors} errors`,
            )
        }
        const report = {
            benchmark: 'database request',
            measured: new Date().toISOString().slice(0, 10),
            machine: machine(),
            method: {
                ...method,
                loadGenerator: 'autocannon 9, same machine, separate process',
                notes: 'PostgreSQL on the same machine; 10 authors, 200 posts; GET /api/posts returns the latest 20 with their author (two queries); pools of 10 connections; APP_ENV=production, LOG_CHANNEL=null',
            },
            latencyRatio: Math.round((framework.latencyAverage / bare.latencyAverage) * 100) / 100,
            throughputShare: Math.round((framework.requestsPerSecond / bare.requestsPerSecond) * 1000) / 10,
            results: [bare, framework],
        }
        writeFileSync(join(directory, 'results', 'database-request.json'), `${JSON.stringify(report, null, 4)}\n`)
        console.log(`\nThe framework's throughput is ${report.throughputShare}% of the hand-written handler's.`)
    } finally {
        await unseed(url)
    }
}

function check() {
    const budgets = JSON.parse(readFileSync(join(directory, 'budgets.json'), 'utf8')) as {
        scope: { maxOverheadOfDatabaseRequestPercent: number }
        databaseRequest: { targetThroughputSharePercent: number; enforced: boolean }
    }
    const scope = JSON.parse(readFileSync(join(directory, 'results', 'scope.json'), 'utf8')) as {
        overhead: { reads: Record<string, { withDatabasePercent: number }> }
    }
    const worst = Math.max(...Object.values(scope.overhead.reads).map((entry) => entry.withDatabasePercent))
    const limit = budgets.scope.maxOverheadOfDatabaseRequestPercent
    if (worst > limit) {
        console.error(`bench:check: the scope costs ${worst}% of a database-backed request; the budget is ${limit}%.`)
        process.exitCode = 1
        return
    }
    console.log(`bench:check: the scope costs at most ${worst}% of a database-backed request (budget ${limit}%).`)
    const database = JSON.parse(readFileSync(join(directory, 'results', 'database-request.json'), 'utf8')) as {
        throughputShare: number
        results: { errors: number }[]
    }
    const { targetThroughputSharePercent: floor, enforced } = budgets.databaseRequest
    if (database.results.some((result) => result.errors > 0)) {
        console.error('bench:check: the recorded database-request run had failed requests; run it again.')
        process.exitCode = 1
    } else if (database.throughputShare < floor) {
        const message = `a database-backed request runs at ${database.throughputShare}% of a hand-written pg handler's throughput; the target is ${floor}%`
        if (enforced) {
            console.error(`bench:check: ${message}.`)
            process.exitCode = 1
        } else console.warn(`bench:check: ${message} (recorded, not yet enforced).`)
    } else {
        console.log(
            `bench:check: a database-backed request runs at ${database.throughputShare}% of a hand-written pg handler's throughput (budget ${floor}%).`,
        )
    }
}

const name = process.argv[2]
if (name === '--check') check()
else if (name === 'scope') await scopeBenchmark()
else if (name === 'overhead') await overheadBenchmark()
else if (name === 'database') await databaseBenchmark()
else {
    console.error('Usage: pnpm bench scope | pnpm bench overhead | pnpm bench database | pnpm bench:check')
    process.exitCode = 2
}
