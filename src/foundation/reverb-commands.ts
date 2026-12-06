// The WebSocket server's command: reverb:start, which serves Laravel Echo and pusher-js until stopped.
import { defineCommand, flag } from '../console/index.ts'
import { loadWs, type ReverbActivity, ReverbServer, reverbProblems } from '../reverb/index.ts'
import { currentApplication } from '../scope/index.ts'
import type { Application } from './application.ts'

function shorten(text: string): string {
    return text.length > 200 ? `${text.slice(0, 199)}…` : text
}

/** One line of `reverb:start --debug`. */
export function describeActivity(activity: ReverbActivity): string {
    switch (activity.kind) {
        case 'connected':
            return `Connection ${activity.socket} opened${activity.origin === null ? '' : ` from ${activity.origin}`}.`
        case 'refused':
            return `Connection refused${activity.origin === null ? '' : ` from ${activity.origin}`}: ${activity.error.message} (${activity.error.code}).`
        case 'disconnected':
            return `Connection ${activity.socket} closed.`
        case 'subscribed':
            return `Connection ${activity.socket} subscribed to ${activity.channel}.`
        case 'unsubscribed':
            return `Connection ${activity.socket} unsubscribed from ${activity.channel}.`
        case 'received':
            return `Message from ${activity.socket}: ${shorten(activity.message)}`
        case 'error':
            return `Error sent to ${activity.socket}: ${activity.error.message} (${activity.error.code}).`
        case 'published':
            return `Event "${activity.event}" sent on ${activity.channel} to ${activity.recipients} ${activity.recipients === 1 ? 'connection' : 'connections'}.`
        case 'whispered':
            return `Client event "${activity.event}" from ${activity.socket} sent on ${activity.channel} to ${activity.recipients} ${activity.recipients === 1 ? 'connection' : 'connections'}.`
    }
}

function stopped(signal: AbortSignal): Promise<void> {
    if (signal.aborted) return Promise.resolve()
    return new Promise((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }))
}

const start = defineCommand({
    name: 'reverb:start',
    description: 'Run the WebSocket server that broadcasts reach browsers through, until stopped (Ctrl+C or SIGTERM).',
    flags: {
        host: flag.string('The address to listen on. Default: REVERB_SERVER_HOST.').optional(),
        port: flag.number('The port to listen on. Default: REVERB_SERVER_PORT.').optional(),
        debug: flag.boolean('Print each connection, message and event.'),
    },
    async run({ flags, io }) {
        const app = currentApplication('reverb:start') as Application
        const config = app.config.reverb
        const ws = loadWs(app.basePath)
        if (ws === null) {
            io.error('The WebSocket server runs on the "ws" package, which is not installed. Install it: npm install ws')
            return 1
        }
        const problems = reverbProblems(config.apps)
        if (problems.length > 0) {
            for (const problem of problems) io.error(problem)
            return 1
        }
        const server = new ReverbServer({
            config,
            ws,
            ...(flags.debug ? { activity: (activity: ReverbActivity) => io.line(describeActivity(activity)) } : {}),
        })
        const host = flags.host ?? config.server.host
        const port = flags.port ?? config.server.port
        try {
            await server.listen(port, host)
        } catch (error) {
            const code = (error as { code?: string }).code
            io.error(
                code === 'EADDRINUSE'
                    ? `Port ${port} on ${host} is in use. Stop what listens there, or set REVERB_SERVER_PORT (or --port) to another.`
                    : `The WebSocket server could not listen on ${host}:${port}: ${(error as Error).message}`,
            )
            return 1
        }
        const address = server.address!
        const apps = config.apps.map((entry) => entry.id).join(', ')
        io.line(`The WebSocket server listens on ${address.address}:${address.port} for ${apps} (Ctrl+C to stop).`)
        await stopped(io.signal)
        await server.close()
        io.line('The WebSocket server stopped.')
        return 0
    },
})

export const reverbCommands = Object.freeze([start])
