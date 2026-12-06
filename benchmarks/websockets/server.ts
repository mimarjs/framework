// The WebSocket server of `pnpm bench websockets`, started as a child process by ../run.ts: one process serving the
// application `bench`, alone or scaled through Redis. It prints `listening <port>` when ready, and answers the
// message `memory` on its IPC channel with its memory after a garbage collection.
//
//   node --expose-gc websockets/server.ts [--redis <url> --channel <scaling channel>]
import { parseArgs } from 'node:util'
import { createClient } from 'redis'
import type { ReverbConfig } from '../../src/config/index.ts'
import type { RedisClient } from '../../src/redis/index.ts'
import { loadWs, ReverbServer, type ReverbScaling } from '../../src/reverb/index.ts'

const { values } = parseArgs({ options: { redis: { type: 'string' }, channel: { type: 'string', default: 'reverb' } } })

const config: ReverbConfig = {
    server: {
        host: '127.0.0.1',
        port: 0,
        path: '',
        maxRequestSize: 1_000_000,
        scaling: { enabled: values.redis !== undefined, channel: values.channel, connection: 'default' },
    },
    apps: [
        {
            id: 'bench',
            key: 'bench-key',
            secret: 'bench-secret',
            allowedOrigins: ['*'],
            pingInterval: Temporal.Duration.from({ minutes: 10 }),
            activityTimeout: Temporal.Duration.from({ seconds: 30 }),
            maxMessageSize: 10_000,
            maxConnections: null,
            acceptClientEventsFrom: 'members',
            rateLimiting: { enabled: false, maxAttempts: 60, decay: Temporal.Duration.from({ seconds: 1 }), terminate: false },
        },
    ],
}

let scaling: ReverbScaling | undefined
if (values.redis !== undefined) {
    const redis = createClient({ url: values.redis }) as unknown as RedisClient
    await redis.connect()
    const subscriber = redis.duplicate()
    await subscriber.connect()
    scaling = { redis, subscriber, channel: values.channel }
}

const ws = loadWs(import.meta.dirname)
if (ws === null) throw new Error('The benchmark needs the ws package.')
const server = new ReverbServer({ config, ws, ...(scaling === undefined ? {} : { scaling }) })
const { port } = await server.listen()

process.on('message', (message) => {
    if (message !== 'memory') return
    globalThis.gc?.()
    const { rss, heapUsed, external } = process.memoryUsage()
    process.send?.({ rss, heapUsed, external })
})
process.on('disconnect', () => {
    void server.close(0).then(async () => {
        await scaling?.subscriber.close()
        await scaling?.redis.close()
        process.exit(0)
    })
})
process.stdout.write(`listening ${port}\n`)
