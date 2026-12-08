// Loads and saves sessions. Server-side drivers keep the values in a store and only the id in the cookie; the cookie
// driver keeps everything in the cookie. Either way the cookie is encrypted with the application key's `session`
// sub-key, whatever other middleware runs, and names the cookie it was made for: `{ n, i }`, or `{ n, i, d, e }` with
// the cookie driver. A cookie opens a session only under that name.
//
// Concurrent requests on one session do not lose writes: a save applies only the keys this request changed, on top of
// what the store holds at that moment, while holding the session's lock.
import { join } from 'node:path'
import { Cache, RedisCacheStore } from '../cache/index.ts'
import type { SessionConfig } from '../config/index.ts'
import type { Encrypter } from '../crypt/index.ts'
import type { DatabaseConnection } from '../db/index.ts'
import { MimarError } from '../errors/index.ts'
import { type CookieOptions, HttpRequest, HttpResponse, serializeCookie } from '../http/index.ts'
import type { RedisManager } from '../redis/index.ts'
import { report } from '../scope/index.ts'
import type { Clock, Frozen } from '../support/index.ts'
import { milliseconds } from '../time/index.ts'
import { newSessionId, Session, type SessionChanges, type SessionData, sessionIdPattern } from './session.ts'
import { CacheSessionStore } from './cache-store.ts'
import { DatabaseSessionStore } from './database.ts'
import { FileSessionStore, MemorySessionStore, type SessionStore } from './stores.ts'

/** What a custom driver's factory receives. */
export interface SessionStoreContext {
    readonly config: Frozen<SessionConfig>
    readonly basePath: string
    readonly clock: Clock
}

export type SessionStoreFactory = (context: SessionStoreContext) => SessionStore

/** A browser keeps at most 4096 bytes for a cookie's name and value. */
export const cookieLimit = 4096

/** Thrown when a session stored in its cookie no longer fits in one. */
export class SessionTooLargeError extends MimarError {
    constructor(bytes: number) {
        super(
            'E_SESSION_TOO_LARGE',
            `The session is ${bytes} bytes once encrypted, more than the ${cookieLimit} bytes a browser keeps in a cookie. Store less in the session (a record's id rather than the record), or keep sessions on the server: SESSION_DRIVER=file.`,
        )
    }
}

export class SessionManager {
    static readonly builtInDrivers: readonly string[] = ['cookie', 'database', 'file', 'memory', 'redis']

    readonly config: Frozen<SessionConfig>
    readonly #basePath: string
    readonly #clock: Clock
    readonly #encrypter: Encrypter
    readonly #drivers: ReadonlyMap<string, SessionStoreFactory>
    readonly #locks = new Map<string, Promise<void>>()
    readonly #dontFlash: () => readonly string[]
    readonly #database: ((name: string | null) => DatabaseConnection) | undefined
    readonly #redis: (() => RedisManager) | undefined
    /**
     * The cookie a session of a server-side driver came with, and the id it names: while the id stays, the same cookie
     * is sent back rather than encrypted again.
     */
    readonly #cookies = new WeakMap<Session, { readonly id: string; readonly cookie: string }>()
    #store: SessionStore | null | undefined

    constructor(options: {
        config: Frozen<SessionConfig>
        basePath: string
        clock: Clock
        /** The application's encrypter; the manager uses its `session` sub-key. */
        encrypter: Encrypter
        drivers?: ReadonlyMap<string, SessionStoreFactory>
        /** Fields never flashed back to a form, besides password fields (`exceptions.dontFlash()`). */
        dontFlash?: () => readonly string[]
        /** The `database` driver's connection by name, or the default connection for null. */
        database?: (name: string | null) => DatabaseConnection
        /** The application's Redis connections, for the `redis` driver. */
        redis?: () => RedisManager
    }) {
        this.config = options.config
        this.#basePath = options.basePath
        this.#clock = options.clock
        this.#encrypter = options.encrypter.forPurpose('session')
        this.#drivers = options.drivers ?? new Map()
        this.#dontFlash = options.dontFlash ?? (() => [])
        this.#database = options.database
        this.#redis = options.redis
    }

    /** Fields never flashed back to a form, besides password fields. */
    dontFlash(): readonly string[] {
        return this.#dontFlash()
    }

    /** Whether `name` is a driver this manager can build. */
    static knows(name: string, drivers: ReadonlyMap<string, unknown>): boolean {
        return SessionManager.builtInDrivers.includes(name) || drivers.has(name)
    }

    /** The store of a server-side driver; null for the cookie driver. */
    store(): SessionStore | null {
        if (this.#store !== undefined) return this.#store
        const { driver } = this.config
        const custom = this.#drivers.get(driver)
        if (custom !== undefined) this.#store = custom({ config: this.config, basePath: this.#basePath, clock: this.#clock })
        else if (driver === 'cookie') this.#store = null
        else if (driver === 'memory') this.#store = new MemorySessionStore(this.#clock)
        else if (driver === 'file') this.#store = new FileSessionStore(join(this.#basePath, this.config.files), this.#clock)
        else if (driver === 'database') {
            const database = this.#database
            if (database === undefined) {
                throw new MimarError(
                    'E_UNKNOWN_DRIVER',
                    'The database session driver needs the database: this session manager was made without one.',
                )
            }
            const name = this.config.connection
            this.#store = new DatabaseSessionStore({
                connection: () => database(name),
                table: this.config.table,
                lifetime: this.config.lifetime,
                clock: this.#clock,
            })
        } else if (driver === 'redis') {
            const redis = this.#redis
            if (redis === undefined) {
                throw new MimarError('E_UNKNOWN_DRIVER', 'The redis session driver needs Redis: this session manager was made without it.')
            }
            const name = this.config.connection ?? 'default'
            // Each session is an entry named by its id, after the cookie's name: `<app>-session:<id>`.
            const cache = new Cache({
                name: 'redis',
                store: new RedisCacheStore(() => redis().connection(name, 'The redis session driver')),
                prefix: `${this.config.cookie}:`,
                clock: this.#clock,
            })
            this.#store = new CacheSessionStore({ cache: () => cache, clock: this.#clock })
        } else {
            throw new MimarError(
                'E_UNKNOWN_DRIVER',
                `SESSION_DRIVER is "${driver}", which is not a session driver. Use cookie, database, file, memory or redis, or register one with app.session().extend().`,
            )
        }
        return this.#store
    }

    /** The request's session: the one its cookie names, or a new one. */
    load(request: HttpRequest<unknown>): Promise<Session> {
        return this.open(HttpRequest.rawCookie(request, this.config.cookie))
    }

    /** The session a cookie value names, or a new one when it is missing, altered, unknown or expired. */
    async open(cookie: string | null): Promise<Session> {
        const sealed = this.#unseal(cookie)
        const store = this.store()
        if (store === null) {
            if (sealed !== null && typeof sealed.e === 'number' && sealed.e > this.#clock.now().epochMilliseconds && isRecord(sealed.d)) {
                return new Session(sealed.i, sealed.d as SessionData)
            }
            return new Session(newSessionId(), null)
        }
        if (sealed === null) return new Session(newSessionId(), null)
        // An id the store does not know is not adopted: a new session gets a new id (no session fixation).
        const data = await store.read(sealed.i)
        if (data === null) return new Session(newSessionId(), null)
        const session = new Session(sealed.i, data)
        if (this.#encrypter.isCurrent(cookie!)) this.#cookies.set(session, { id: sealed.i, cookie: cookie! })
        return session
    }

    /** Saves the session and sets its cookie on the response. */
    async save(session: Session, response: HttpResponse): Promise<HttpResponse> {
        const changes = Session.changes(session)
        const expiresAt = this.#clock.now().add({ milliseconds: milliseconds(this.config.lifetime) })
        const store = this.store()
        const name = this.config.cookie
        let value: string
        if (store === null) {
            value = this.#encrypter.encrypt({ n: name, i: changes.id, d: changes.data, e: expiresAt.epochMilliseconds })
        } else {
            await this.#write(store, changes, expiresAt)
            const incoming = this.#cookies.get(session)
            value =
                incoming !== undefined && incoming.id === changes.id ? incoming.cookie : this.#encrypter.encrypt({ n: name, i: changes.id })
            this.#cookies.set(session, { id: changes.id, cookie: value })
        }
        Session.saved(session)
        const cookie = { name, value, options: this.cookieOptions() }
        const bytes = serializeCookie(cookie, false).split(';')[0]!.length
        if (bytes > cookieLimit) throw new SessionTooLargeError(bytes)
        if (store !== null && Math.random() < 0.02) store.prune?.().catch((error: unknown) => report(error, { during: 'pruning sessions' }))
        return new HttpResponse(response.statusCode, response.body, response.headers, {
            cookies: [...response.cookies.filter((item) => item.name !== cookie.name), cookie],
            session: [],
        })
    }

    /** Puts values in the session a cookie names (or a new one) and returns its cookie: for tests (`withSession`). */
    async seed(data: SessionData, cookie: string | null = null): Promise<{ name: string; value: string }> {
        const session = await this.open(cookie)
        session.put(data)
        const response = await this.save(session, new HttpResponse(204, { kind: 'empty' }))
        const saved = response.cookies.find((item) => item.name === this.config.cookie)!
        return { name: saved.name, value: saved.value }
    }

    /** The session cookie's options, from the configuration. */
    cookieOptions(): CookieOptions {
        const { config } = this
        return {
            ...(config.expireOnClose ? {} : { maxAge: Math.floor(milliseconds(config.lifetime) / 1000) }),
            path: config.path,
            ...(config.domain ? { domain: config.domain } : {}),
            secure: config.secure,
            httpOnly: true,
            sameSite: config.sameSite,
            raw: true,
        }
    }

    async #write(store: SessionStore, changes: SessionChanges, expiresAt: Temporal.Instant): Promise<void> {
        await this.#lock(store, changes.id, async () => {
            let data = changes.data
            if (changes.delta !== null) {
                const current = (await store.read(changes.id)) ?? {}
                for (const key of changes.delta.removed) delete current[key]
                data = { ...current, ...changes.delta.set }
            }
            await store.write(changes.id, data, expiresAt)
        })
        for (const id of changes.replaced) await store.destroy(id)
    }

    async #lock<R>(store: SessionStore, id: string, work: () => Promise<R>): Promise<R> {
        const previous = this.#locks.get(id) ?? Promise.resolve()
        let release: () => void = () => {}
        const mine = new Promise<void>((resolve) => {
            release = resolve
        })
        const chained = previous.then(() => mine)
        this.#locks.set(id, chained)
        await previous
        try {
            return await (store.lock ? store.lock(id, work) : work())
        } finally {
            release()
            if (this.#locks.get(id) === chained) this.#locks.delete(id)
        }
    }

    #unseal(cookie: string | null): { i: string; d?: unknown; e?: unknown } | null {
        if (cookie === null || cookie === '') return null
        try {
            const sealed = this.#encrypter.decrypt<unknown>(cookie)
            if (!isRecord(sealed) || sealed.n !== this.config.cookie || typeof sealed.i !== 'string' || !sessionIdPattern.test(sealed.i)) {
                return null
            }
            return sealed as { i: string; d?: unknown; e?: unknown }
        } catch {
            return null
        }
    }
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
}
