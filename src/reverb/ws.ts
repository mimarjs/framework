// The `ws` package, an optional peer: the WebSocket server speaks the protocol through it. Only what the server uses is
// typed here, so the framework's types do not need it installed.
import type { IncomingMessage } from 'node:http'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import type { Duplex } from 'node:stream'

export interface WsSocket {
    readonly readyState: number
    send(data: string): void
    ping(): void
    close(code?: number, reason?: string): void
    terminate(): void
    on(event: 'message', listener: (data: Buffer | ArrayBuffer | Buffer[], isBinary: boolean) => void): this
    on(event: 'close', listener: (code: number) => void): this
    on(event: 'ping' | 'pong', listener: () => void): this
    on(event: 'error', listener: (error: Error) => void): this
}

export interface WsServer {
    handleUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer, done: (socket: WsSocket) => void): void
    close(): void
}

export interface WsModule {
    WebSocketServer: new (options: { noServer: true; maxPayload: number; perMessageDeflate: false; clientTracking: false }) => WsServer
}

/** The `ws` package as the application installed it, else as the framework finds it, else null. */
export function loadWs(basePath: string): WsModule | null {
    for (const from of [join(basePath, 'package.json'), import.meta.url]) {
        try {
            return createRequire(from)('ws') as WsModule
        } catch (error) {
            if ((error as { code?: string }).code !== 'MODULE_NOT_FOUND') throw error
        }
    }
    return null
}

/** The state of an open socket, as `ws` numbers it. */
export const wsOpen = 1
