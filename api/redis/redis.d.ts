import type { RedisClientType } from 'redis';
import type { RedisConfig } from '../config/index.ts';
import { MimarError } from '../errors/index.ts';
import type { Frozen } from '../support/index.ts';
/** A node-redis client: `await client.set('key', 'value')`. */
export type RedisClient = RedisClientType;
/** The `redis` package is an optional peer: installed by the applications that use Redis. */
export declare class MissingRedisPackageError extends MimarError {
    constructor(what: string);
}
/** A connection name that is not configured. */
export declare class UnknownRedisConnectionError extends MimarError {
    constructor(name: string, known: readonly string[]);
}
export declare class RedisManager {
    #private;
    constructor(options: {
        config: Frozen<RedisConfig>;
        /** The application root: the `redis` package is looked up from there, as the application installs it. */
        basePath: string;
        /** Where connection failures are written: one line when a connection fails, none while it keeps retrying. */
        log?: (message: string, values: Record<string, unknown>) => void;
    });
    /** The configured connection names. */
    names(): string[];
    /** Whether the `redis` package can be loaded. */
    installed(): boolean;
    /** The client of `name`, made and connected on first use. Commands sent while it connects wait for it. */
    connection(name?: string, what?: string): RedisClient;
    /** Closes every client: pending commands finish first. */
    close(): Promise<void>;
}
/** The application's Redis connections. */
export declare const redis: Readonly<{
    /**
     * The node-redis client of a connection: `default` (REDIS_DB) unless named. It connects on first use and closes
     * when the application stops: `await redis.connection().set('key', 'value', { expiration: { type: 'EX', value: 60 } })`.
     */
    connection: (name?: string) => RedisClient;
}>;
