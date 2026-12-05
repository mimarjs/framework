import { type Cache } from '../cache/index.ts';
import type { Clock } from '../support/index.ts';
import type { SessionData } from './session.ts';
import type { SessionStore } from './stores.ts';
export declare class CacheSessionStore implements SessionStore {
    #private;
    /** `cache` is called on each use, so its store is chosen on first use. */
    constructor(options: {
        cache: () => Cache;
        clock: Clock;
    });
    read(id: string): Promise<SessionData | null>;
    write(id: string, data: SessionData, expiresAt: Temporal.Instant): Promise<void>;
    destroy(id: string): Promise<void>;
    lock<R>(id: string, work: () => Promise<R>): Promise<R>;
}
