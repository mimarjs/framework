import { MimarError } from '../errors/index.ts';
export interface PoolOptions<C> {
    readonly name: string;
    readonly max: number;
    readonly timeoutMs: number;
    create(): Promise<C>;
    destroy(connection: C): Promise<void> | void;
}
/** Thrown by `acquire()` once the pool is closed. */
export declare class PoolClosedError extends MimarError {
    constructor(name: string);
}
export declare class GenericPool<C> {
    #private;
    constructor(options: PoolOptions<C>);
    acquire(signal?: AbortSignal): Promise<C>;
    /** Returns a connection. A broken one is destroyed and its place freed for a new connection. */
    release(connection: C, broken?: boolean): void;
    stats(): {
        open: number;
        idle: number;
        waiting: number;
    };
    close(): Promise<void>;
}
