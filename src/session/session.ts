// A visitor's session: values kept between requests, flash data that lives for exactly one more request, the CSRF
// token, and the last page viewed. Values are stored as JSON.
import { randomBytes } from 'node:crypto'
import { MimarError } from '../errors/index.ts'
import { scopeSlot } from '../scope/index.ts'
import { isJsonValue, type JsonValue } from '../support/index.ts'
import { createSessionTable } from './database.ts'

export type SessionData = { [key: string]: JsonValue }

/** The format of a session id: 40 characters from 30 random bytes. Anything else is ignored and replaced. */
export const sessionIdPattern = /^[A-Za-z0-9_-]{40}$/

/**
 * The key under which authentication keeps the signed-in user in the session: `{ id, password }`, the id and a digest of
 * the password hash. The `database` driver copies the id to the row's user_id.
 */
export const userSessionKey = '_auth'

export function newSessionId(): string {
    return randomBytes(30).toString('base64url')
}

function newToken(): string {
    return randomBytes(30).toString('base64url')
}

interface FlashState {
    new: string[]
    old: string[]
}

/** What saving a session writes: everything (a new or replaced session) or only what changed since it was loaded. */
export interface SessionChanges {
    readonly id: string
    /** Ids this session had before `regenerate()` or `invalidate()`: their records are removed. */
    readonly replaced: readonly string[]
    readonly data: SessionData
    /** Null when the whole record is written; otherwise the keys set and removed during the request. */
    readonly delta: { readonly set: SessionData; readonly removed: readonly string[] } | null
}

export class Session {
    #id: string
    #whole: boolean
    readonly #data: Map<string, JsonValue>
    #loaded: Map<string, string>
    readonly #replaced: string[] = []

    /** A session loaded from its store (`data`), or a new one (`data` null). */
    constructor(id: string, data: SessionData | null) {
        if (!sessionIdPattern.test(id)) throw new MimarError('E_INVALID_SESSION_ID', 'A session id is 40 characters from newSessionId().')
        this.#id = id
        this.#whole = data === null
        this.#data = new Map(Object.entries(data ?? {}))
        this.#loaded = new Map([...this.#data].map(([key, value]) => [key, JSON.stringify(value)]))
    }

    id(): string {
        return this.#id
    }

    get<T = JsonValue>(key: string): T | undefined
    get<T>(key: string, fallback: T): T
    get(key: string, fallback?: unknown): unknown {
        return this.#data.get(key) ?? fallback
    }

    /** Whether the key holds a value other than null. */
    has(key: string): boolean {
        return (this.#data.get(key) ?? null) !== null
    }

    put(key: string, value: JsonValue): void
    put(values: Readonly<Record<string, JsonValue>>): void
    put(key: string | Readonly<Record<string, JsonValue>>, value?: JsonValue): void {
        const entries = typeof key === 'string' ? [[key, value] as const] : Object.entries(key)
        for (const [name, item] of entries) {
            if (item === undefined || !isJsonValue(item)) {
                throw new MimarError(
                    'E_SESSION_VALUE',
                    `The session value "${name}" is not JSON. Sessions store JSON: keep plain objects, strings and numbers there (a record's id rather than the record, an instant's toString()).`,
                )
            }
            this.#data.set(name, structuredClone(item))
        }
    }

    /** Reads a value and removes it. */
    pull<T = JsonValue>(key: string, fallback?: T): T | undefined {
        const value = this.get<T>(key) ?? fallback
        this.forget(key)
        return value
    }

    forget(...keys: string[]): void {
        for (const key of keys) this.#data.delete(key)
    }

    /** Removes every value. */
    flush(): void {
        this.#data.clear()
        this.#whole = true
    }

    /** A copy of every value, the framework's own (`_token`, `_flash`, …) included. */
    all(): SessionData {
        return structuredClone(Object.fromEntries(this.#data))
    }

    /** Gives the session a new id and a new CSRF token, keeping its values. Call it on sign-in, against session fixation. */
    regenerate(): void {
        this.#replaced.push(this.#id)
        this.#id = newSessionId()
        this.#whole = true
        this.regenerateToken()
    }

    /** Removes every value and gives the session a new id and token. Call it on sign-out. */
    invalidate(): void {
        this.flush()
        this.regenerate()
    }

    /** The CSRF token, created with the session. */
    token(): string {
        let token = this.#data.get('_token')
        if (typeof token !== 'string') {
            token = newToken()
            this.#data.set('_token', token)
        }
        return token
    }

    regenerateToken(): void {
        this.#data.set('_token', newToken())
    }

    /** Stores a value for this request and the next one only. */
    flash(key: string, value: JsonValue): void {
        this.put(key, value)
        const state = this.#flash()
        this.#setFlash({ new: [...new Set([...state.new, key])], old: state.old.filter((item) => item !== key) })
    }

    /** Keeps flashed values one more request. Without keys, keeps them all. */
    keep(...keys: string[]): void {
        const state = this.#flash()
        const kept = keys.length === 0 ? state.old : keys
        this.#setFlash({ new: [...new Set([...state.new, ...kept])], old: state.old.filter((item) => !kept.includes(item)) })
    }

    /** The last page viewed in this session (a path), for `back()`. */
    previousUrl(): string | null {
        const url = this.#data.get('_previous_url')
        return typeof url === 'string' ? url : null
    }

    /** Validation errors flashed by the previous request, by field. */
    errors(bag = 'default'): Readonly<Record<string, readonly string[]>> {
        const bags = this.#data.get('_errors')
        const errors = bags !== null && typeof bags === 'object' && !Array.isArray(bags) && Object.hasOwn(bags, bag) ? bags[bag] : undefined
        // Without a prototype: a field name such as `constructor` gives that field's errors or nothing, never what
        // every object inherits.
        const fields: Record<string, readonly string[]> = Object.create(null)
        return errors !== null && typeof errors === 'object' && !Array.isArray(errors) ? Object.assign(fields, errors) : fields
    }

    /** The input flashed by the previous request (a form being shown again): a dotted path, or all of it. */
    old(path?: string): JsonValue | undefined {
        const input = this.#data.get('_old_input')
        if (path === undefined) return input
        return path.split('.').reduce<JsonValue | undefined>((value, key) => {
            if (value === null || typeof value !== 'object') return undefined
            if (Array.isArray(value)) return value[Number(key)]
            return Object.hasOwn(value, key) ? value[key] : undefined
        }, input)
    }

    #flash(): FlashState {
        const value = this.#data.get('_flash') as Partial<FlashState> | undefined
        return { new: [...(value?.new ?? [])], old: [...(value?.old ?? [])] }
    }

    #setFlash(state: FlashState): void {
        if (state.new.length === 0 && state.old.length === 0) this.#data.delete('_flash')
        else this.#data.set('_flash', { new: state.new, old: state.old })
    }

    /** Remembers the page being viewed, for the next request's `back()`. */
    static rememberUrl(session: Session, url: string): void {
        session.#data.set('_previous_url', url)
    }

    /**
     * Ends the request for the session: values flashed by the previous request go, values flashed by this one become
     * old. Returns what to write.
     */
    static changes(session: Session): SessionChanges {
        const state = session.#flash()
        for (const key of state.old) if (!state.new.includes(key)) session.#data.delete(key)
        session.#setFlash({ new: [], old: state.new })
        session.token()
        const data = Object.fromEntries(session.#data)
        if (session.#whole) return { id: session.#id, replaced: [...session.#replaced], data, delta: null }
        const set: SessionData = {}
        for (const [key, value] of session.#data) if (session.#loaded.get(key) !== JSON.stringify(value)) set[key] = value
        const removed = [...session.#loaded.keys()].filter((key) => !session.#data.has(key))
        return { id: session.#id, replaced: [...session.#replaced], data, delta: { set, removed } }
    }

    /** After a save: what was written becomes the baseline for the next one. */
    static saved(session: Session): void {
        session.#loaded = new Map([...session.#data].map(([key, value]) => [key, JSON.stringify(value)]))
        session.#whole = false
        session.#replaced.length = 0
    }
}

/** The session of the current request, set by startSession(). */
export const sessionSlot = scopeSlot<Session>('session')

function current(helper: string): Session {
    const value = sessionSlot.get()
    if (value === undefined) {
        throw new MimarError(
            'E_SESSION_NOT_STARTED',
            `${helper} needs a session, and this route has none. Move the route to routes/web.ts, or add startSession() to its middleware.`,
        )
    }
    return value
}

/** The current request's session. */
export const session = Object.freeze({
    get: (<T>(key: string, fallback?: T) => current('session.get()').get(key, fallback)) as {
        <T = JsonValue>(key: string): T | undefined
        <T>(key: string, fallback: T): T
    },
    has: (key: string): boolean => current('session.has()').has(key),
    put: ((key: string | Readonly<Record<string, JsonValue>>, value?: JsonValue) =>
        current('session.put()').put(key as string, value as JsonValue)) as {
        (key: string, value: JsonValue): void
        (values: Readonly<Record<string, JsonValue>>): void
    },
    pull: <T = JsonValue>(key: string, fallback?: T): T | undefined => current('session.pull()').pull<T>(key, fallback),
    forget: (...keys: string[]): void => current('session.forget()').forget(...keys),
    flush: (): void => current('session.flush()').flush(),
    all: (): SessionData => current('session.all()').all(),
    regenerate: (): void => current('session.regenerate()').regenerate(),
    invalidate: (): void => current('session.invalidate()').invalidate(),
    token: (): string => current('session.token()').token(),
    regenerateToken: (): void => current('session.regenerateToken()').regenerateToken(),
    id: (): string => current('session.id()').id(),
    previousUrl: (): string | null => current('session.previousUrl()').previousUrl(),
    /** The Session object itself. */
    current: (): Session => current('session.current()'),
    /** Makes the table of the `database` driver, in a migration: `await session.createTable()`. */
    createTable: (): Promise<void> => createSessionTable(),
})

/** Values that live for this request and the next one: status messages after a redirect. */
export const flash = Object.freeze({
    put: (key: string, value: JsonValue): void => current('flash.put()').flash(key, value),
    get: (<T>(key: string, fallback?: T) => current('flash.get()').get(key, fallback)) as {
        <T = JsonValue>(key: string): T | undefined
        <T>(key: string, fallback: T): T
    },
    /** Keeps flashed values one more request. Without keys, keeps them all. */
    keep: (...keys: string[]): void => current('flash.keep()').keep(...keys),
})

/** The value a form field had when it was last submitted and failed validation: `old('email')`, `old('address.city')`. */
export function old<T = JsonValue>(path: string, fallback?: T): T | undefined {
    const value = sessionSlot.get()?.old(path)
    return (value ?? fallback) as T | undefined
}

/** The validation errors flashed for the form being shown again. */
export const errors = Object.freeze({
    all: (bag = 'default'): Readonly<Record<string, readonly string[]>> => sessionSlot.get()?.errors(bag) ?? {},
    has: (field: string, bag = 'default'): boolean => (sessionSlot.get()?.errors(bag)[field]?.length ?? 0) > 0,
    get: (field: string, bag = 'default'): readonly string[] => sessionSlot.get()?.errors(bag)[field] ?? [],
    first: (field: string, bag = 'default'): string | null => sessionSlot.get()?.errors(bag)[field]?.[0] ?? null,
    any: (bag = 'default'): boolean => Object.keys(sessionSlot.get()?.errors(bag) ?? {}).length > 0,
})
