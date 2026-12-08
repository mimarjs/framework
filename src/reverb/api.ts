// The HTTP API applications publish through and read channels from, as Pusher and Laravel Reverb answer it. Every request
// is signed with the application's secret; a missing or wrong signature, or one older than ten minutes, is refused.
import { createHash, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { pusherHmac } from '../broadcast/index.ts'
import { isChannelName } from '../events/index.ts'
import { type InfoFields, parseInfo, type ReverbApp } from './app.ts'

/** How far a request's auth_timestamp may be from the server's clock, in seconds. */
export const signatureTolerance = 600

/** The parameters a signature does not cover: itself, the body's digest (recomputed), and Laravel Reverb's route values. */
const unsigned: readonly string[] = Object.freeze(['auth_signature', 'body_md5', 'appId', 'appKey', 'channelName'])

export interface SignedRequest {
    readonly method: string
    /** The path as sent, escaped, from `/apps/`. */
    readonly path: string
    readonly query: URLSearchParams
    readonly body: string
}

/** Whether a request's auth_signature signs its method, path and parameters (with the body's MD5) and is recent. */
export function verifySignature(secret: string, request: SignedRequest, now: number): boolean {
    const names = [...new Set(request.query.keys())].filter((name) => !unsigned.includes(name))
    if (request.body !== '') names.push('body_md5')
    names.sort()
    const digest = createHash('md5').update(request.body).digest('hex')
    const query = names.map((name) => `${name}=${name === 'body_md5' ? digest : (request.query.get(name) ?? '')}`).join('&')
    const expected = Buffer.from(pusherHmac(secret, `${request.method}\n${request.path}\n${query}`))
    const given = Buffer.from(request.query.get('auth_signature') ?? '')
    const timestamp = Number(request.query.get('auth_timestamp'))
    const recent = Number.isFinite(timestamp) && Math.abs(now - timestamp) <= signatureTolerance
    return given.length === expected.length && timingSafeEqual(given, expected) && recent
}

function send(response: ServerResponse, status: number, body: unknown): void {
    const text = typeof body === 'string' ? body : JSON.stringify(body)
    response.writeHead(status, {
        'content-type': typeof body === 'string' ? 'text/plain; charset=utf-8' : 'application/json',
        'content-length': Buffer.byteLength(text),
    })
    response.end(text)
}

/** Reads a request's body up to `limit` bytes; null when it is larger. */
async function readBody(request: IncomingMessage, limit: number): Promise<string | null> {
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of request as AsyncIterable<Buffer>) {
        size += chunk.length
        if (size > limit) return null
        chunks.push(chunk)
    }
    return Buffer.concat(chunks).toString('utf8')
}

/** Validation errors in the shape and wording of Laravel's validator, which Laravel Reverb answers with. */
class FieldErrors {
    readonly errors: Record<string, string[]> = {}

    add(field: string, message: string): void {
        if (this.errors[field] === undefined) this.errors[field] = []
        this.errors[field].push(message)
    }

    get any(): boolean {
        return Object.keys(this.errors).length > 0
    }

    requireString(value: unknown, field: string): void {
        if (value === undefined || value === null || value === '') this.add(field, `The ${label(field)} field is required.`)
        else if (typeof value !== 'string') this.add(field, `The ${label(field)} field must be a string.`)
    }

    optionalString(value: unknown, field: string): void {
        if (value !== undefined && value !== null && typeof value !== 'string')
            this.add(field, `The ${label(field)} field must be a string.`)
    }

    /** A channel's name, which has the characters a browser can subscribe to: no other reaches a subscriber or Redis. */
    channelName(value: string, field: string): void {
        if (!isChannelName(value)) this.add(field, `The ${label(field)} field format is invalid.`)
    }

    /** The event's channels: its `channels` list, or its one `channel`. */
    channels(list: unknown, single: unknown): string[] {
        if (list !== undefined && list !== null) {
            if (!Array.isArray(list)) {
                this.add('channels', 'The channels field must be an array.')
                return []
            }
            const names: string[] = []
            list.forEach((name, index) => {
                if (typeof name !== 'string') this.add(`channels.${index}`, `The channels.${index} field must be a string.`)
                else {
                    this.channelName(name, `channels.${index}`)
                    names.push(name)
                }
            })
            return names
        }
        if (single !== undefined && single !== null) {
            if (typeof single !== 'string') {
                this.add('channel', 'The channel field must be a string.')
                return []
            }
            this.channelName(single, 'channel')
            return [single]
        }
        this.add('channels', 'The channels field is required when channel is not present.')
        this.add('channel', 'The channel field is required when channels is not present.')
        return []
    }
}

function label(field: string): string {
    return field.replaceAll('_', ' ')
}

function isObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseObject(body: string): Record<string, unknown> | null {
    try {
        const value = JSON.parse(body) as unknown
        return isObject(value) ? value : null
    } catch {
        return null
    }
}

async function infoFor(app: ReverbApp, channels: readonly string[], want: InfoFields): Promise<Record<string, Record<string, unknown>>> {
    const names = [...new Set(channels)]
    const details = await Promise.all(names.map((name) => app.info(name, want)))
    return Object.fromEntries(names.map((name, index) => [name, details[index]!]))
}

export interface ApiContext {
    readonly apps: readonly ReverbApp[]
    readonly maxRequestSize: number
    /** Seconds since the epoch. */
    readonly now: () => number
}

/** The answer about a channel whose name no channel can have. */
const invalidChannel: [number, unknown] = [400, 'The channel name is invalid.']

/** The API's routes, after the server's path prefix: what each method and path answers with. */
type Route = (app: ReverbApp, request: SignedRequest, params: Readonly<Record<string, string>>) => Promise<[number, unknown]>

const routes: readonly { readonly method: string; readonly pattern: RegExp; readonly names: readonly string[]; readonly answer: Route }[] =
    [
        { method: 'POST', pattern: /^\/apps\/([^/]+)\/events$/, names: ['app'], answer: events },
        { method: 'POST', pattern: /^\/apps\/([^/]+)\/batch_events$/, names: ['app'], answer: batchEvents },
        {
            method: 'GET',
            pattern: /^\/apps\/([^/]+)\/connections$/,
            names: ['app'],
            answer: async (app) => [200, { connections: await app.subscribed() }],
        },
        {
            method: 'GET',
            pattern: /^\/apps\/([^/]+)\/channels$/,
            names: ['app'],
            answer: async (app, request) => [
                200,
                { channels: await app.list(request.query.get('filter_by_prefix') ?? '', parseInfo(request.query.get('info'))) },
            ],
        },
        {
            method: 'GET',
            pattern: /^\/apps\/([^/]+)\/channels\/([^/]+)$/,
            names: ['app', 'channel'],
            answer: async (app, request, params) =>
                isChannelName(params.channel!)
                    ? [200, await app.info(params.channel!, { ...parseInfo(request.query.get('info')), occupied: true })]
                    : invalidChannel,
        },
        {
            method: 'GET',
            pattern: /^\/apps\/([^/]+)\/channels\/([^/]+)\/users$/,
            names: ['app', 'channel'],
            answer: async (app, _request, params) => {
                if (!isChannelName(params.channel!)) return invalidChannel
                const users = await app.users(params.channel!)
                if (users === 'unoccupied') return [404, {}]
                if (users === 'not presence') return [400, {}]
                return [200, { users: users.map((id) => ({ id })) }]
            },
        },
        {
            method: 'POST',
            pattern: /^\/apps\/([^/]+)\/users\/([^/]+)\/terminate_connections$/,
            names: ['app', 'user'],
            answer: async (app, _request, params) => {
                await app.terminate(params.user!)
                return [200, {}]
            },
        },
    ]

/**
 * Answers an HTTP API request whose path, after the server's prefix, is `path`. False when no route matches the path,
 * for the server to answer with a 404.
 */
export async function answerApi(
    context: ApiContext,
    request: IncomingMessage,
    response: ServerResponse,
    path: string,
    fullPath: string,
    query: URLSearchParams,
): Promise<boolean> {
    const matching = routes.filter((route) => route.pattern.test(path))
    if (matching.length === 0) return false
    const route = matching.find((candidate) => candidate.method === request.method)
    if (route === undefined) {
        response.setHeader('allow', matching.map((candidate) => candidate.method).join(', '))
        send(response, 405, 'Method not allowed.')
        return true
    }
    const values = route.pattern.exec(path)!.slice(1)
    const params: Record<string, string> = {}
    for (const [index, name] of route.names.entries()) {
        try {
            params[name] = decodeURIComponent(values[index]!)
        } catch {
            return false
        }
    }
    const app = context.apps.find((candidate) => candidate.id === params.app)
    if (app === undefined) {
        send(response, 404, `No matching application for ID [${params.app}].`)
        return true
    }
    const body = await readBody(request, context.maxRequestSize)
    if (body === null) {
        response.setHeader('connection', 'close')
        send(response, 413, 'The request body is too large.')
        return true
    }
    // The broadcaster signs the path from /apps/; a client given the server's prefix in its URL signs it with the prefix.
    const signed = (signedPath: string) =>
        verifySignature(app.config.secret, { method: request.method ?? 'GET', path: signedPath, query, body }, context.now())
    if (!signed(path) && (fullPath === path || !signed(fullPath))) {
        send(response, 401, 'Authentication signature invalid.')
        return true
    }
    const [status, answer] = await route.answer(app, { method: request.method ?? 'GET', path, query, body }, params)
    send(response, status, answer)
    return true
}

async function events(app: ReverbApp, request: SignedRequest): Promise<[number, unknown]> {
    const body = parseObject(request.body)
    if (body === null) return [400, 'The request body must be a JSON object.']
    const errors = new FieldErrors()
    errors.requireString(body.name, 'name')
    errors.requireString(body.data, 'data')
    const channels = errors.channels(body.channels, body.channel)
    errors.optionalString(body.socket_id, 'socket_id')
    errors.optionalString(body.info, 'info')
    if (errors.any) return [422, errors.errors]
    await app.publish(body.name as string, body.data as string, channels, (body.socket_id as string | null | undefined) ?? null)
    if (typeof body.info !== 'string') return [200, {}]
    return [200, { channels: await infoFor(app, channels, parseInfo(body.info)) }]
}

async function batchEvents(app: ReverbApp, request: SignedRequest): Promise<[number, unknown]> {
    const body = parseObject(request.body)
    if (body === null) return [400, 'The request body must be a JSON object.']
    const errors = new FieldErrors()
    if (body.batch === undefined || body.batch === null) errors.add('batch', 'The batch field is required.')
    else if (!Array.isArray(body.batch)) errors.add('batch', 'The batch field must be an array.')
    const items = (Array.isArray(body.batch) ? body.batch : []).map((item: unknown) => (isObject(item) ? item : {}))
    items.forEach((item, index) => {
        const prefix = `batch.${index}`
        errors.requireString(item.name, `${prefix}.name`)
        errors.requireString(item.data, `${prefix}.data`)
        if (item.channel === undefined || item.channel === null) {
            errors.add(`${prefix}.channel`, `The ${prefix}.channel field is required.`)
        } else if (typeof item.channel !== 'string') {
            errors.add(`${prefix}.channel`, `The ${prefix}.channel field must be a string.`)
        } else errors.channelName(item.channel, `${prefix}.channel`)
        errors.optionalString(item.socket_id, `${prefix}.socket_id`)
        errors.optionalString(item.info, `${prefix}.info`)
    })
    if (errors.any) return [422, errors.errors]
    let answered = false
    const results: Record<string, unknown>[] = []
    for (const item of items) {
        const channel = item.channel as string
        await app.publish(item.name as string, item.data as string, [channel], (item.socket_id as string | null | undefined) ?? null)
        if (typeof item.info !== 'string') {
            results.push({})
            continue
        }
        answered = true
        results.push(await app.info(channel, parseInfo(item.info)))
    }
    return [200, { batch: answered ? results : {} }]
}
