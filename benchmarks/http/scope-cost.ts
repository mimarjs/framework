// What the request scope costs a request, measured in one process: the handler of server.ts run in a loop, within the
// scope and without it. Started as a child process by ../run.ts, which reads the JSON it prints.
//
//   node http/scope-cost.ts
//
// Each round times a batch of requests without the scope and a batch within it, in alternating order, and takes the
// difference of their times per request. The result is the median of those differences: a busy machine slows both
// halves of a round alike, which it does not do to two servers loaded one after the other. A warm-up pass runs first,
// so the JIT has settled before anything is timed.
import { AsyncLocalStorage } from 'node:async_hooks'

interface Scope {
    readonly app: { readonly name: string }
    readonly request: object
    user: { id: number } | null
}

const storage = new AsyncLocalStorage<Scope>()
const app = { name: 'bench' }
const request = {}

async function readScope(): Promise<number> {
    const scope = storage.getStore()
    if (scope === undefined) throw new Error('outside a scope')
    return scope.app.name.length
}

async function readConstant(): Promise<number> {
    return app.name.length
}

async function handle(reads: number, read: () => Promise<number>): Promise<number> {
    let total = 0
    for (let index = 0; index < reads; index++) total += await read()
    return total
}

const requestsPerBatch = 2_000
const warmUpRounds = 20
const rounds = 101

/** The time a request takes in a batch, in microseconds. */
async function batch(reads: number, scoped: boolean): Promise<number> {
    const from = performance.now()
    for (let index = 0; index < requestsPerBatch; index++) {
        if (scoped) await storage.run({ app, request, user: null }, () => handle(reads, readScope))
        else await handle(reads, readConstant)
    }
    return ((performance.now() - from) * 1_000) / requestsPerBatch
}

const median = (values: readonly number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!
const nanoseconds = (microseconds: number) => Math.round(microseconds * 1_000) / 1_000

async function measure(reads: number, count: number) {
    const without: number[] = []
    const within: number[] = []
    const differences: number[] = []
    for (let round = 0; round < count; round++) {
        const scopedFirst = round % 2 === 1
        const first = await batch(reads, scopedFirst)
        const second = await batch(reads, !scopedFirst)
        const [plain, scoped] = scopedFirst ? [second, first] : [first, second]
        without.push(plain)
        within.push(scoped)
        differences.push(scoped - plain)
    }
    return {
        withoutMicroseconds: nanoseconds(median(without)),
        withinMicroseconds: nanoseconds(median(within)),
        microsecondsPerRequest: nanoseconds(median(differences)),
    }
}

const readCounts = [0, 5, 20, 50]
for (const reads of readCounts) await measure(reads, warmUpRounds)
const results: Record<number, Awaited<ReturnType<typeof measure>>> = {}
for (const reads of readCounts) results[reads] = await measure(reads, rounds)
console.log(JSON.stringify({ requestsPerBatch, warmUpRounds, rounds, reads: results }))
