import type { Clock } from '../support/index.ts';
import { type SessionData } from './session.ts';
/** A place to keep sessions. Implement it to add a driver: `app.session().extend('name', (context) => new MyStore())`. */
export interface SessionStore {
    /** The session's values, or null when there is none or it has expired. */
    read(id: string): Promise<SessionData | null>;
    write(id: string, data: SessionData, expiresAt: Temporal.Instant): Promise<void>;
    destroy(id: string): Promise<void>;
    /**
     * Runs `work` while no other process saves the same session. Optional: saves within one process are always
     * serialized. A store shared by several processes (files, a database, Redis) implements it.
     */
    lock?<R>(id: string, work: () => Promise<R>): Promise<R>;
    /** Removes expired sessions; returns how many. */
    prune?(): Promise<number>;
}
/** Sessions in this process's memory, for tests. They are lost on restart and not shared between processes. */
export declare class MemorySessionStore implements SessionStore {
    #private;
    constructor(clock: Clock);
    read(id: string): Promise<SessionData | null>;
    write(id: string, data: SessionData, expiresAt: Temporal.Instant): Promise<void>;
    destroy(id: string): Promise<void>;
    prune(): Promise<number>;
}
/** One file per session in a folder (storage/framework/sessions). Saves from several processes are serialized with lock files. */
export declare class FileSessionStore implements SessionStore {
    #private;
    constructor(directory: string, clock: Clock);
    read(id: string): Promise<SessionData | null>;
    write(id: string, data: SessionData, expiresAt: Temporal.Instant): Promise<void>;
    destroy(id: string): Promise<void>;
    lock<R>(id: string, work: () => Promise<R>): Promise<R>;
    prune(): Promise<number>;
}
