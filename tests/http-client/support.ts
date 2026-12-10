// Helpers for the HTTP client's tests: a test application to send from, and a local server to send to.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { createTestApp, type TestApplication, type TestOverrides } from 'mimarjs/testing'
import { app as fixture } from '../fixtures/app/bootstrap.ts'

/** Runs `body` inside the scope of a fresh test application, as a test of an application would. */
export async function inApp(body: (app: TestApplication) => Promise<void>, overrides: TestOverrides = {}): Promise<void> {
    const instance = await createTestApp(fixture, { ...overrides, env: { LOG_CHANNEL: 'null', ...overrides.env } })
    try {
        await instance.app.scope(() => body(instance), 'test')
    } finally {
        await instance.app.close()
    }
}

/** What the server saw of one request. */
export interface Received {
    readonly method: string
    readonly url: string
    readonly headers: IncomingMessage['headers']
    readonly body: Buffer
}

export type Handler = (request: IncomingMessage, response: ServerResponse, body: Buffer) => void | Promise<void>

/** Starts a server on 127.0.0.1, runs `body` with its origin and what it received, then stops it. */
export async function withServer(handler: Handler, body: (origin: string, received: Received[]) => Promise<void>): Promise<void> {
    const received: Received[] = []
    const server = createServer(async (request, response) => {
        const chunks: Buffer[] = []
        for await (const chunk of request) chunks.push(chunk as Buffer)
        const bytes = Buffer.concat(chunks)
        received.push({ method: request.method ?? '', url: request.url ?? '', headers: request.headers, body: bytes })
        try {
            await handler(request, response, bytes)
        } catch (error) {
            response.destroy(error as Error)
        }
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as AddressInfo
    try {
        await body(`http://127.0.0.1:${port}`, received)
    } finally {
        server.closeAllConnections()
        await new Promise<void>((resolve) => server.close(() => resolve()))
    }
}

/** Answers with `body` as JSON. */
export function json(response: ServerResponse, body: unknown, status = 200, headers: Record<string, string> = {}): void {
    response.writeHead(status, { 'content-type': 'application/json', ...headers })
    response.end(JSON.stringify(body))
}

/** Echoes the request back as JSON: method, path, headers and body text. */
export const echo: Handler = (request, response, body) =>
    json(response, { method: request.method, url: request.url, headers: request.headers, body: body.toString('utf8') })

/** A port on 127.0.0.1 that nothing listens on. */
export async function closedPort(): Promise<number> {
    const server = createServer()
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as AddressInfo
    await new Promise<void>((resolve) => server.close(() => resolve()))
    return port
}

/** Collects garbage and lets finalizers run, as a busy process might between receiving a response and reading it. */
export async function collectGarbage(): Promise<void> {
    setFlagsFromString('--expose-gc')
    const gc = runInNewContext('gc') as () => void
    for (let turn = 0; turn < 5; turn++) {
        gc()
        await new Promise((resolve) => setImmediate(resolve))
    }
}
