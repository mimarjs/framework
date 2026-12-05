import type { SessionConfig } from '../config/index.ts';
import type { Encrypter } from '../crypt/index.ts';
import type { DatabaseConnection } from '../db/index.ts';
import { MimarError } from '../errors/index.ts';
import { type CookieOptions, HttpRequest, HttpResponse } from '../http/index.ts';
import type { RedisManager } from '../redis/index.ts';
import type { Clock, Frozen } from '../support/index.ts';
import { Session, type SessionData } from './session.ts';
import { type SessionStore } from './stores.ts';
/** What a custom driver's factory receives. */
export interface SessionStoreContext {
    readonly config: Frozen<SessionConfig>;
    readonly basePath: string;
    readonly clock: Clock;
}
export type SessionStoreFactory = (context: SessionStoreContext) => SessionStore;
/** A browser keeps at most 4096 bytes for a cookie's name and value. */
export declare const cookieLimit = 4096;
/** Thrown when a session stored in its cookie no longer fits in one. */
export declare class SessionTooLargeError extends MimarError {
    constructor(bytes: number);
}
export declare class SessionManager {
    #private;
    static readonly builtInDrivers: readonly string[];
    readonly config: Frozen<SessionConfig>;
    constructor(options: {
        config: Frozen<SessionConfig>;
        basePath: string;
        clock: Clock;
        /** The application's encrypter; the manager uses its `session` sub-key. */
        encrypter: Encrypter;
        drivers?: ReadonlyMap<string, SessionStoreFactory>;
        /** Fields never flashed back to a form, besides password fields (`exceptions.dontFlash()`). */
        dontFlash?: () => readonly string[];
        /** The `database` driver's connection by name, or the default connection for null. */
        database?: (name: string | null) => DatabaseConnection;
        /** The application's Redis connections, for the `redis` driver. */
        redis?: () => RedisManager;
    });
    /** Fields never flashed back to a form, besides password fields. */
    dontFlash(): readonly string[];
    /** Whether `name` is a driver this manager can build. */
    static knows(name: string, drivers: ReadonlyMap<string, unknown>): boolean;
    /** The store of a server-side driver; null for the cookie driver. */
    store(): SessionStore | null;
    /** The request's session: the one its cookie names, or a new one. */
    load(request: HttpRequest<unknown>): Promise<Session>;
    /** The session a cookie value names, or a new one when it is missing, altered, unknown or expired. */
    open(cookie: string | null): Promise<Session>;
    /** Saves the session and sets its cookie on the response. */
    save(session: Session, response: HttpResponse): Promise<HttpResponse>;
    /** Puts values in the session a cookie names (or a new one) and returns its cookie: for tests (`withSession`). */
    seed(data: SessionData, cookie?: string | null): Promise<{
        name: string;
        value: string;
    }>;
    /** The session cookie's options, from the configuration. */
    cookieOptions(): CookieOptions;
}
