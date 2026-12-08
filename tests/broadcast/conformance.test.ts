// The broadcast driver conformance suite against the built-in drivers: `pusher` (and so `reverb`) through a server
// that speaks the Pusher HTTP API and records what it receives, and `log` through the lines it writes.
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { after, before } from 'node:test'
import { Application } from 'mimarjs'
import { LogBroadcastDriver, PusherBroadcastDriver, signChannel } from 'mimarjs/broadcast'
import { createTestApp } from 'mimarjs/testing'
import { type ReceivedBroadcast, testBroadcastDriver } from 'mimarjs/testing/conformance'

const basePath = join(import.meta.dirname, '..', 'fixtures', 'app')

interface PusherEvent {
    name: string
    channels: string[]
    data: string
    socket_id?: string
}

/** Records the events published to it, as the Pusher HTTP API takes them. */
class PusherService {
    readonly events: PusherEvent[] = []
    #server: Server | null = null

    get url(): string {
        return `http://127.0.0.1:${(this.#server!.address() as AddressInfo).port}`
    }

    async start(): Promise<void> {
        this.#server = createServer((request, response) => {
            const chunks: Buffer[] = []
            request.on('data', (chunk: Buffer) => chunks.push(chunk))
            request.on('end', () => {
                this.events.push(JSON.parse(Buffer.concat(chunks).toString('utf8')) as PusherEvent)
                response.writeHead(200, { 'content-type': 'application/json' }).end('{}')
            })
        })
        await new Promise<void>((resolve) => this.#server!.listen(0, '127.0.0.1', resolve))
    }

    async stop(): Promise<void> {
        await new Promise<void>((resolve) => this.#server!.close(() => resolve()))
    }
}

const service = new PusherService()
before(() => service.start())
after(() => service.stop())

testBroadcastDriver('pusher', async () => {
    const app = await createTestApp(Application.configure({ basePath }).create(), { env: { LOG_CHANNEL: 'null' } })
    const from = service.events.length
    const settings = { appId: 'app-id', key: 'app-key', secret: 'app-secret', url: service.url }
    return {
        driver: new PusherBroadcastDriver(settings, () => 1_700_000_000),
        run: (work) => app.app.scope(work),
        received: async () =>
            service.events.slice(from).flatMap((event): ReceivedBroadcast[] =>
                event.channels.map((channel) => ({
                    channel,
                    event: event.name,
                    data: JSON.parse(event.data),
                    socket: event.socket_id ?? null,
                })),
            ),
        accepts: (auth, socketId, channel) => signChannel('app-key', 'app-secret', socketId, channel, auth.channel_data).auth === auth.auth,
    }
})

testBroadcastDriver('log', () => {
    const lines: Record<string, unknown>[] = []
    return {
        driver: new LogBroadcastDriver((_message, values) => void lines.push(values)),
        received: async () =>
            lines.flatMap((line) =>
                (line.channels as string[]).map((channel) => ({
                    channel,
                    event: line.event as string,
                    data: line.data,
                    socket: (line.except as string | undefined) ?? null,
                })),
            ),
    }
})
