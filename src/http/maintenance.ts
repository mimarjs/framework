// Maintenance mode (`mimar down` / `mimar up`) and form method spoofing: global middleware that runs before routing.
import { timingSafeEqual } from 'node:crypto'
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { Encrypter } from '../crypt/index.ts'
import { HttpError } from '../errors/index.ts'
import { currentApplication } from '../scope/index.ts'
import { matches } from '../str/index.ts'
import { defineMiddleware } from './middleware.ts'
import { HttpRequest, mediaTypeOf } from './request.ts'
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

/** How long a server trusts what it last read of the maintenance file. */
const recheckMilliseconds = 1000

/**
 * An application's maintenance mode, kept in the file `mimar down` writes (Laravel's `FileBasedMaintenanceMode`).
 * Requests ask it whether the application is down, and it reads the file at most once a second: a server notices
 * `mimar down` run in another process within a second, and `activate()` or `deactivate()` in its own process at once.
 */
export class MaintenanceMode {
    readonly file: string
    #state: MaintenanceState | null = null
    #readAt = Number.NEGATIVE_INFINITY

    constructor(file: string) {
        this.file = file
    }

    /** Whether the application is down. */
    active(): boolean {
        return this.data() !== null
    }

    /** What `mimar down` wrote, or null when the application is up. */
    data(): MaintenanceState | null {
        const now = performance.now()
        if (now - this.#readAt >= recheckMilliseconds) {
            this.#state = readMaintenance(this.file)
            this.#readAt = now
        }
        return this.#state
    }

    /** Takes the application down. */
    activate(state: MaintenanceState): void {
        mkdirSync(dirname(this.file), { recursive: true })
        writeFileSync(this.file, `${JSON.stringify(state)}\n`)
        this.#state = state
        this.#readAt = performance.now()
    }

    /** Brings the application back up. */
    deactivate(): void {
        rmSync(this.file, { force: true })
        this.#state = null
        this.#readAt = performance.now()
    }
}

const bypassCookie = 'mimar_maintenance'

/** Compares in time that does not depend on where the two differ, so the secret cannot be guessed a character at a time. */
function same(given: string, expected: string): boolean {
    const a = Buffer.from(given)
    const b = Buffer.from(expected)
    return a.length === b.length && timingSafeEqual(a, b)
}

/**
 * Answers 503 while the application is down (the file `mimar down` writes exists), except for paths in `except` and for
 * browsers that visited /<secret>. The health route is answered before this runs. Given the application's
 * `MaintenanceMode`, `down` and `up` in the same process take effect at once; given a file, within a second.
 */
export const maintenance = defineMiddleware(
    (options: ({ mode: MaintenanceMode } | { file: string }) & { except?: readonly string[] }): Middleware => {
        const mode = 'mode' in options ? options.mode : new MaintenanceMode(options.file)
        return async (request, next) => {
            const state = mode.data()
            if (state === null || matches(options.except ?? [], request.path)) return next(request)
            // An empty secret is none: its path would be `/`, the home page every visitor asks for.
            if (state.secret) {
                const encrypter = currentApplication('maintenance()').resolve(Encrypter).forPurpose('maintenance')
                // The cookie is for this time down only: one handed out during an earlier one does not let a browser in
                // later, even with the same secret.
                const pass = `${state.time}:${state.secret}`
                if (same(request.path, `/${state.secret}`)) {
                    return redirect('/').cookie(bypassCookie, encrypter.sign(pass), { maxAge: 12 * 3600, raw: true })
                }
                const cookie = HttpRequest.rawCookie(request, bypassCookie)
                if (cookie !== null && encrypter.verify(pass, cookie)) return next(request)
            }
            throw new HttpError(503, 'Service Unavailable', state.retry === null ? {} : { 'retry-after': String(state.retry) })
        }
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
            if (wanted === null && mediaTypeOf(request.header('content-type')) === 'application/x-www-form-urlencoded') {
                wanted = new URLSearchParams(await request.text()).get('_method')
            }
            const method = wanted?.toUpperCase()
            if (method === 'PUT' || method === 'PATCH' || method === 'DELETE') HttpRequest.overrideMethod(request, method)
        }
        return next(request)
    },
    'spoofMethod',
)
