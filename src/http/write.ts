// Sending a response: to a Node ServerResponse, or as a web-standard Response.
import { createReadStream, statSync } from 'node:fs'
import type { ServerResponse } from 'node:http'
import { extname } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { HttpError } from '../errors/index.ts'
import { responseBody } from '../support/index.ts'
import { serializeCookie } from './cookies.ts'
import { HttpResponse } from './response.ts'
import { toWire } from './wire.ts'

const contentTypes: Readonly<Record<string, string>> = Object.freeze({
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.map': 'application/json; charset=utf-8',
    '.txt': 'text/plain; charset=utf-8',
    '.xml': 'application/xml; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.avif': 'image/avif',
    '.ico': 'image/x-icon',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2',
    '.pdf': 'application/pdf',
    '.zip': 'application/zip',
    '.csv': 'text/csv; charset=utf-8',
    '.webmanifest': 'application/manifest+json',
})

export function contentTypeOf(path: string): string {
    return contentTypes[extname(path).toLowerCase()] ?? 'application/octet-stream'
}

/**
 * Checks cookies, serializes JSON bodies and checks files before anything is written, so a cookie a browser would
 * refuse, a serialization error (a Password in the data) or a missing file still becomes a proper error response.
 * `secure` is whether the request came over https: the default for each cookie's Secure flag.
 */
export function prepare(response: HttpResponse, secure: boolean): HttpResponse {
    for (const cookie of response.cookies) serializeCookie(cookie, secure)
    if (response.body.kind === 'json') {
        const text = JSON.stringify(toWire(response.body.value)) ?? 'null'
        return new HttpResponse(response.statusCode, { kind: 'text', text }, response.headers, {
            cookies: response.cookies,
            session: response.session,
        })
    }
    if (response.body.kind === 'file') {
        let size: number
        try {
            const stats = statSync(response.body.path)
            if (!stats.isFile()) throw new Error('not a file')
            size = stats.size
        } catch {
            throw new HttpError(404)
        }
        let prepared = response.header('content-length', String(size))
        if (response.headers['content-type'] === undefined) prepared = prepared.header('content-type', contentTypeOf(response.body.path))
        if (response.body.downloadName !== null) {
            const name = response.body.downloadName
            prepared = prepared.header(
                'content-disposition',
                `attachment; filename="${name.replace(/["\\\r\n]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name)}`,
            )
        }
        return prepared
    }
    return response
}

function bodyBytes(response: HttpResponse): Uint8Array | null {
    if (response.body.kind === 'text') return Buffer.from(response.body.text, 'utf8')
    if (response.body.kind === 'bytes') return response.body.bytes
    if (response.body.kind === 'empty') return new Uint8Array()
    return null
}

/** Writes a prepared response to a Node response. `head` sends headers only. */
export async function writeToNode(
    response: HttpResponse,
    target: ServerResponse,
    head: boolean,
    signal: AbortSignal,
    secure = false,
): Promise<void> {
    const body = response.body
    // Text is written as it is: Node sends a string body in one write with the headers.
    const bytes = body.kind === 'text' ? body.text : bodyBytes(response)
    const headers: Record<string, string | string[]> = { ...response.headers }
    if (response.cookies.length > 0) headers['set-cookie'] = response.cookies.map((cookie) => serializeCookie(cookie, secure))
    if (bytes !== null && response.statusCode !== 204 && response.statusCode !== 304) {
        headers['content-length'] = String(typeof bytes === 'string' ? Buffer.byteLength(bytes) : bytes.byteLength)
    }
    target.writeHead(response.statusCode, headers)
    if (head || response.statusCode === 204 || response.statusCode === 304) {
        target.end()
        return
    }
    if (bytes !== null) {
        target.end(bytes)
        return
    }
    if (body.kind === 'file') {
        await pipeline(createReadStream(body.path), target)
        return
    }
    if (body.kind === 'web') {
        if (body.response.body === null) target.end()
        else await pipeline(Readable.fromWeb(body.response.body as import('node:stream/web').ReadableStream), target)
        return
    }
    if (body.kind === 'stream') {
        const write = (chunk: string | Uint8Array) =>
            new Promise<void>((resolve, reject) => {
                if (target.destroyed) return reject(new Error('The client closed the connection.'))
                if (target.write(chunk)) resolve()
                else target.once('drain', resolve)
            })
        try {
            await body.produce(write, signal)
        } finally {
            target.end()
        }
    }
}

/** Converts a prepared response to a web-standard Response (for `app.fetch` and in-process tests). */
export function toWebResponse(response: HttpResponse, head: boolean, signal: AbortSignal, secure = false): Response {
    const headers = new Headers(response.headers)
    for (const cookie of response.cookies) headers.append('set-cookie', serializeCookie(cookie, secure))
    const empty = head || response.statusCode === 204 || response.statusCode === 304
    const bytes = bodyBytes(response)
    if (bytes !== null) {
        if (!empty) headers.set('content-length', String(bytes.byteLength))
        return new Response(empty ? null : bytes, { status: response.statusCode, headers })
    }
    const body = response.body
    if (empty) return new Response(null, { status: response.statusCode, headers })
    if (body.kind === 'file')
        return new Response(Readable.toWeb(createReadStream(body.path)) as ReadableStream, { status: response.statusCode, headers })
    // The new Response keeps the handler's until its body is read: fetch cancels the unread body of a collected Response.
    if (body.kind === 'web') return new Response(responseBody(body.response), { status: response.statusCode, headers })
    if (body.kind === 'stream') {
        const stream = new ReadableStream<Uint8Array>({
            async start(controller) {
                try {
                    await body.produce(async (chunk) => controller.enqueue(typeof chunk === 'string' ? Buffer.from(chunk) : chunk), signal)
                    controller.close()
                } catch (error) {
                    controller.error(error)
                }
            },
        })
        return new Response(stream, { status: response.statusCode, headers })
    }
    return new Response(null, { status: response.statusCode, headers })
}
