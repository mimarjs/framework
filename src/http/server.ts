// The HTTP server: node:http around the kernel, with timeouts against slow clients and a graceful stop.
import { createServer, type Server } from 'node:http'
import type { AddressInfo, Socket } from 'node:net'
import type { HttpKernel } from './kernel.ts'
import { fixedSecurityHeaders } from './middleware.ts'

/** The fixed security headers, as header lines for the answers this file writes to the socket itself. */
const securityLines = Object.entries(fixedSecurityHeaders)
    .map(([name, value]) => `${name}: ${value}\r\n`)
    .join('')

export interface ServerOptions {
    host: string
    port: number
    /** Requests in flight get this long to finish when the server stops; after that they are answered 503 and closed. */
    shutdownTimeoutMs: number
    /** Time to receive a request's headers. */
    headersTimeoutMs?: number
    /** Time to receive a whole request. */
    requestTimeoutMs?: number
    /** Largest request header section, in bytes. */
    maxHeaderSize?: number
}

export class HttpServer {
    readonly #kernel: HttpKernel
    readonly #options: ServerOptions
    readonly #server: Server
    readonly #sockets = new Set<Socket>()
    #stopping: Promise<void> | null = null

    constructor(kernel: HttpKernel, options: ServerOptions) {
        this.#kernel = kernel
        this.#options = options
        const headersTimeout = options.headersTimeoutMs ?? 20_000
        this.#server = createServer(
            {
                maxHeaderSize: options.maxHeaderSize ?? 16 * 1024,
                requestTimeout: options.requestTimeoutMs ?? 60_000,
                // how often Node looks for connections over their header or request timeout (its default is 30 s)
                connectionsCheckingInterval: Math.min(1000, Math.max(25, Math.floor(headersTimeout / 4))),
            },
            (request, response) => {
                if (this.#stopping !== null) response.setHeader('connection', 'close')
                kernel.listener(request, response)
            },
        )
        this.#server.headersTimeout = headersTimeout
        this.#server.keepAliveTimeout = 5_000
        this.#server.on('connection', (socket) => {
            this.#sockets.add(socket)
            socket.once('close', () => this.#sockets.delete(socket))
        })
        this.#server.on('clientError', (_error, socket) => {
            if (socket.writable && !socket.writableEnded)
                socket.end(`HTTP/1.1 400 Bad Request\r\nconnection: close\r\ncontent-length: 0\r\n${securityLines}\r\n`)
            else socket.destroy()
        })
    }

    /** Starts listening. Resolves with the address, once connections are accepted. */
    listen(): Promise<AddressInfo> {
        return new Promise((resolve, reject) => {
            this.#server.once('error', reject)
            this.#server.listen(this.#options.port, this.#options.host, () => {
                this.#server.off('error', reject)
                resolve(this.#server.address() as AddressInfo)
            })
        })
    }

    get listening(): boolean {
        return this.#server.listening
    }

    /**
     * Stops accepting connections, closes idle keep-alive connections, waits for requests in flight (up to the shutdown
     * timeout), then closes whatever is left.
     */
    stop(): Promise<void> {
        this.#stopping ??= (async () => {
            const closed = new Promise<void>((resolve) => this.#server.close(() => resolve()))
            this.#server.closeIdleConnections()
            let timer: NodeJS.Timeout | undefined
            const timeout = new Promise<'timeout'>((resolve) => {
                timer = setTimeout(() => resolve('timeout'), this.#options.shutdownTimeoutMs)
            })
            const result = await Promise.race([this.#kernel.drain().then(() => 'drained' as const), timeout])
            clearTimeout(timer)
            if (result === 'timeout') {
                for (const socket of this.#sockets) {
                    if (socket.writable)
                        socket.end(`HTTP/1.1 503 Service Unavailable\r\nconnection: close\r\ncontent-length: 0\r\n${securityLines}\r\n`)
                    socket.destroy()
                }
            }
            this.#server.closeAllConnections()
            await closed
        })()
        return this.#stopping
    }
}
