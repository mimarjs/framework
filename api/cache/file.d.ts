import type { Clock } from '../support/index.ts';
import { type CacheStore } from './store.ts';
export declare class FileCacheStore implements CacheStore {
    #private;
    constructor(directory: string, clock: Clock);
    get(key: string): Promise<string | null>;
    put(key: string, value: string, ttl: number | null): Promise<void>;
    add(key: string, value: string, ttl: number | null): Promise<boolean>;
    increment(key: string, by: number): Promise<number | null>;
    forget(key: string): Promise<boolean>;
    flush(prefix: string): Promise<void>;
    acquireLock(name: string, owner: string, ttl: number): Promise<boolean>;
    refreshLock(name: string, owner: string, ttl: number): Promise<boolean>;
    releaseLock(name: string, owner: string): Promise<boolean>;
    lockOwner(name: string): Promise<string | null>;
    prune(): Promise<number>;
}
