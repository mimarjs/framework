// A minimal HTTP server for one benchmark scenario. Started as a child process by ../run.ts, which loads it from
// another process; it prints `listening <port>` when ready.
//
//   node http/server.ts --scope none|run --reads <n> --db <milliseconds>
//
// --scope run   wraps each request in AsyncLocalStorage.run with a scope object, as the framework's kernel will.
// --reads n     the handler makes n awaited helper calls; with a scope, each one reads it (the way `auth.user()`
//               or `cache.get()` will), without a scope each returns a constant. Both variants await the same number of
//               times, so the difference between them is the cost of the scope alone.
// --db ms       one awaited timer of that many milliseconds, standing in for a database query.
import { AsyncLocalStorage } from 'node:async_hooks'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { setTimeout as sleep } from 'node:timers/promises'
import { parseArgs } from 'node:util'

const { values } = parseArgs({
    options: { scope: { type: 'string', default: 'none' }, reads: { type: 'string', default: '0' }, db: { type: 'string', default: '0' } },
})
const useScope = values.scope === 'run'
const reads = Number(values.reads)
const database = Number(values.db)

interface Scope {
    readonly app: { readonly name: string }
    readonly request: IncomingMessage
    user: { id: number } | null
}

const storage = new AsyncLocalStorage<Scope>()
const app = { name: 'bench' }

async function readScope(): Promise<number> {
    const scope = storage.getStore()
    if (scope === undefined) throw new Error('outside a scope')
    return scope.app.name.length
}

async function readConstant(): Promise<number> {
    return app.name.length
}

async function handle(_request: IncomingMessage, response: ServerResponse): Promise<void> {
    let total = 0
    const read = useScope ? readScope : readConstant
    for (let index = 0; index < reads; index++) total += await read()
    if (database > 0) await sleep(database)
    const body = `{"ok":true,"n":${total}}`
    response.writeHead(200, { 'content-type': 'application/json', 'content-length': body.length })
    response.end(body)
}

const server = createServer((request, response) => {
    if (!useScope) {
        void handle(request, response)
        return
    }
    storage.run({ app, request, user: null }, () => void handle(request, response))
})
server.keepAliveTimeout = 65_000
server.listen(0, '127.0.0.1', () => {
    const address = server.address()
    console.log(`listening ${typeof address === 'object' && address ? address.port : 0}`)
})
process.on('SIGTERM', () => server.close(() => process.exit(0)))
