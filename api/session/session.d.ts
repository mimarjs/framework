import { type JsonValue } from '../support/index.ts';
export type SessionData = {
    [key: string]: JsonValue;
};
/** The format of a session id: 40 characters from 30 random bytes. Anything else is ignored and replaced. */
export declare const sessionIdPattern: RegExp;
/**
 * The key under which authentication keeps the signed-in user in the session: `{ id, password }`, the id and a digest of
 * the password hash. The `database` driver copies the id to the row's user_id.
 */
export declare const userSessionKey = "_auth";
export declare function newSessionId(): string;
/** What saving a session writes: everything (a new or replaced session) or only what changed since it was loaded. */
export interface SessionChanges {
    readonly id: string;
    /** Ids this session had before `regenerate()` or `invalidate()`: their records are removed. */
    readonly replaced: readonly string[];
    readonly data: SessionData;
    /** Null when the whole record is written; otherwise the keys set and removed during the request. */
    readonly delta: {
        readonly set: SessionData;
        readonly removed: readonly string[];
    } | null;
}
export declare class Session {
    #private;
    /** A session loaded from its store (`data`), or a new one (`data` null). */
    constructor(id: string, data: SessionData | null);
    id(): string;
    get<T = JsonValue>(key: string): T | undefined;
    get<T>(key: string, fallback: T): T;
    /** Whether the key holds a value other than null. */
    has(key: string): boolean;
    put(key: string, value: JsonValue): void;
    put(values: Readonly<Record<string, JsonValue>>): void;
    /** Reads a value and removes it. */
    pull<T = JsonValue>(key: string, fallback?: T): T | undefined;
    forget(...keys: string[]): void;
    /** Removes every value. */
    flush(): void;
    /** A copy of every value, the framework's own (`_token`, `_flash`, …) included. */
    all(): SessionData;
    /** Gives the session a new id and a new CSRF token, keeping its values. Call it on sign-in, against session fixation. */
    regenerate(): void;
    /** Removes every value and gives the session a new id and token. Call it on sign-out. */
    invalidate(): void;
    /** The CSRF token, created with the session. */
    token(): string;
    regenerateToken(): void;
    /** Stores a value for this request and the next one only. */
    flash(key: string, value: JsonValue): void;
    /** Keeps flashed values one more request. Without keys, keeps them all. */
    keep(...keys: string[]): void;
    /** The last page viewed in this session (a path), for `back()`. */
    previousUrl(): string | null;
    /** Validation errors flashed by the previous request, by field. */
    errors(bag?: string): Readonly<Record<string, readonly string[]>>;
    /** The input flashed by the previous request (a form being shown again): a dotted path, or all of it. */
    old(path?: string): JsonValue | undefined;
    /** Remembers the page being viewed, for the next request's `back()`. */
    static rememberUrl(session: Session, url: string): void;
    /**
     * Ends the request for the session: values flashed by the previous request go, values flashed by this one become
     * old. Returns what to write.
     */
    static changes(session: Session): SessionChanges;
    /** After a save: what was written becomes the baseline for the next one. */
    static saved(session: Session): void;
}
/** The session of the current request, set by startSession(). */
export declare const sessionSlot: import("../scope/scope.ts").ScopeSlot<Session>;
/** The current request's session. */
export declare const session: Readonly<{
    get: {
        <T = JsonValue>(key: string): T | undefined;
        <T>(key: string, fallback: T): T;
    };
    has: (key: string) => boolean;
    put: {
        (key: string, value: JsonValue): void;
        (values: Readonly<Record<string, JsonValue>>): void;
    };
    pull: <T = JsonValue>(key: string, fallback?: T) => T | undefined;
    forget: (...keys: string[]) => void;
    flush: () => void;
    all: () => SessionData;
    regenerate: () => void;
    invalidate: () => void;
    token: () => string;
    regenerateToken: () => void;
    id: () => string;
    previousUrl: () => string | null;
    /** The Session object itself. */
    current: () => Session;
    /** Makes the table of the `database` driver, in a migration: `await session.createTable()`. */
    createTable: () => Promise<void>;
}>;
/** Values that live for this request and the next one: status messages after a redirect. */
export declare const flash: Readonly<{
    put: (key: string, value: JsonValue) => void;
    get: {
        <T = JsonValue>(key: string): T | undefined;
        <T>(key: string, fallback: T): T;
    };
    /** Keeps flashed values one more request. Without keys, keeps them all. */
    keep: (...keys: string[]) => void;
}>;
/** The value a form field had when it was last submitted and failed validation: `old('email')`, `old('address.city')`. */
export declare function old<T = JsonValue>(path: string, fallback?: T): T | undefined;
/** The validation errors flashed for the form being shown again. */
export declare const errors: Readonly<{
    all: (bag?: string) => Readonly<Record<string, readonly string[]>>;
    has: (field: string, bag?: string) => boolean;
    get: (field: string, bag?: string) => readonly string[];
    first: (field: string, bag?: string) => string | null;
    any: (bag?: string) => boolean;
}>;
