// Maintenance mode (`mimar down` / `mimar up`) and form method spoofing: global middleware that runs before routing.
import { readFileSync, statSync } from 'node:fs'
import { Encrypter } from '../crypt/index.ts'
import { HttpError } from '../errors/index.ts'
import { currentApplication } from '../scope/index.ts'
import { matches } from '../str/index.ts'
import { defineMiddleware } from './middleware.ts'
import { HttpRequest } from './request.ts'
import { redirect } from './response.ts'
import type { Middleware } from './types.ts'

/** What `mimar down` writes to storage/framework/down. */
export interface MaintenanceState {
    /** When the application went down, in epoch milliseconds. */
    readonly time: number
    /** Visiting /<secret> lets the browser in while the application is down. */
    readonly secret: string | null
    /** Seconds, for the Retry-After header. */
    readonly retry: number | null
}

/** The maintenance state in `file`, or null when the application is up. */
export function readMaintenance(file: string): MaintenanceState | null {
    // Asked on every request: a stat that cannot throw is far cheaper than a failed read.
    if (statSync(file, { throwIfNoEntry: false }) === undefined) return null
    let text: string
    try {
        text = readFileSync(file, 'utf8')
    } catch {
        return null
    }
    try {
        const state = JSON.parse(text) as Partial<MaintenanceState>
        return {
            time: Number(state.time ?? 0),
            secret: typeof state.secret === 'string' ? state.secret : null,
            retry: typeof state.retry === 'number' ? state.retry : null,
        }
    } catch {
        return { time: 0, secret: null, retry: null }
    }
}

const bypassCookie = 'mimar_maintenance'

/**
 * Answers 503 while the application is down (the file `mimar down` writes exists), except for paths in `except` and for
 * browsers that visited /<secret>. The health route is answered before this runs.
 */
export const maintenance = defineMiddleware(
    (options: { file: string; except?: readonly string[] }): Middleware =>
        async (request, next) => {
            const state = readMaintenance(options.file)
            if (state === null || matches(options.except ?? [], request.path)) return next(request)
            if (state.secret !== null) {
                const encrypter = currentApplication('maintenance()').resolve(Encrypter).forPurpose('maintenance')
                if (request.path === `/${state.secret}`) {
                    return redirect('/').cookie(bypassCookie, encrypter.sign(state.secret), { maxAge: 12 * 3600, raw: true })
                }
                const cookie = HttpRequest.rawCookie(request, bypassCookie)
                if (cookie !== null && encrypter.verify(state.secret, cookie)) return next(request)
            }
            throw new HttpError(503, 'Service Unavailable', state.retry === null ? {} : { 'retry-after': String(state.retry) })
        },
    'maintenance',
)

/**
 * Lets an HTML form send PUT, PATCH or DELETE: a POST with `_method` in its urlencoded body (`methodField()`) or in
 * its query string (for multipart forms) is routed as that method.
 */
export const spoofMethod = defineMiddleware(
    (): Middleware => async (request, next) => {
        if (request.method === 'POST') {
            let wanted = request.url.searchParams.get('_method')
            if (wanted === null && /application\/x-www-form-urlencoded/i.test(request.header('content-type') ?? '')) {
                wanted = new URLSearchParams(await request.text()).get('_method')
            }
            const method = wanted?.toUpperCase()
            if (method === 'PUT' || method === 'PATCH' || method === 'DELETE') HttpRequest.overrideMethod(request, method)
        }
        return next(request)
    },
    'spoofMethod',
)
