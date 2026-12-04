// The benchmark harness. One fixed methodology for every HTTP benchmark:
//
//   - the server runs in its own process; the load generator (autocannon) in this one;
//   - a warm-up run, then a measured run, with fixed connection count and duration;
//   - every result records the Node version, the machine and the methodology next to the numbers;
//   - results are compared only with results from the same machine.
//
//   pnpm bench scope            run the scope-overhead benchmark and write results/scope.json
//   pnpm bench overhead         the framework's request overhead (examples/hello) against bare node:http
//   pnpm bench:check            check the recorded results against budgets.json
import { spawn } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { cpus, totalmem } from 'node:os'
import { join } from 'node:path'
import autocannon from 'autocannon'

const method = { warmupSeconds: 3, durationSeconds: 10, connections: 50, pipelining: 1 }
const directory = import.meta.dirname

interface Scenario {
    name: string
    args: string[]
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

async function load(port: number, seconds: number) {
    return autocannon({
        url: `http://127.0.0.1:${port}/`,
        connections: method.connections,
        pipelining: method.pipelining,
        duration: seconds,
    })
}

async function measure(scenario: Scenario, server?: Started): Promise<Measurement> {
    server ??= await start(scenario)
    try {
        await load(server.port, method.warmupSeconds)
        const result = await load(server.port, method.durationSeconds)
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
        { name: 'examples/hello GET /api/greetings through the full stack', args: [] },
        await startProcess(
            ['--conditions=mimar-source', join(directory, '..', 'examples', 'hello', 'main.ts'), 'serve', '--port=0'],
            /at http:\/\/[^:]+:(\d+) /,
            {
                APP_ENV: 'production',
                APP_KEY: `base64:${Buffer.alloc(32, 1).toString('base64')}`,
                APP_URL: 'http://127.0.0.1',
                LOG_CHANNEL: 'null',
            },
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

function check() {
    const budgets = JSON.parse(readFileSync(join(directory, 'budgets.json'), 'utf8')) as {
        scope: { maxOverheadOfDatabaseRequestPercent: number }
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
}

const name = process.argv[2]
if (name === '--check') check()
else if (name === 'scope') await scopeBenchmark()
else if (name === 'overhead') await overheadBenchmark()
else {
    console.error('Usage: pnpm bench scope | pnpm bench overhead | pnpm bench:check')
    process.exitCode = 2
}
