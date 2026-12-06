// Redis connections. The framework does not wrap Redis commands: `redis.connection()` is the node-redis client itself,
// made from the REDIS_ variables on first use and closed when the application stops. node-redis traces its own
// commands on the `node-redis:command` diagnostics channel.
import { createRequire } from 'node:module'
import { join } from 'node:path'
import type { RedisClientType } from 'redis'
import type { RedisConfig, RedisConnectionConfig } from '../config/index.ts'
import { MimarError } from '../errors/index.ts'
import { currentApplication } from '../scope/index.ts'
import type { Frozen } from '../support/index.ts'
import { milliseconds } from '../time/index.ts'

/** A node-redis client: `await client.set('key', 'value')`. */
export type RedisClient = RedisClientType

/** The `redis` package is an optional peer: installed by the applications that use Redis. */
export class MissingRedisPackageError extends MimarError {
    constructor(what: string) {
        super('E_MISSING_DRIVER_PACKAGE', `${what} needs the "redis" package, which is not installed. Install it: npm install redis`)
    }
}

/** A connection name that is not configured. */
export class UnknownRedisConnectionError extends MimarError {
    constructor(name: string, known: readonly string[]) {
        super(
            'E_UNKNOWN_REDIS_CONNECTION',
            `There is no Redis connection named "${name}". The connections are: ${known.join(', ')}. Add one in config/redis.ts.`,
        )
    }
}

interface RedisModule {
    createClient(options: object): RedisClient
}

/** The node-redis options of one connection. A URL gives the address and credentials; the database is always set. */
function clientOptions(name: string, config: Frozen<RedisConnectionConfig>): object {
    const socket = { connectTimeout: 10_000, reconnectStrategy: (retries: number) => Math.min(100 * 2 ** retries, 3_000) }
    const credentials = {
        ...(config.username === null ? {} : { username: config.username }),
        ...(config.password === null ? {} : { password: config.password }),
    }
    // A command waits to be sent while the connection is down, but not for ever: after the timeout it fails.
    const common = {
        name: `mimar-${name}`,
        database: config.database,
        commandOptions: { timeout: milliseconds(config.timeout) },
        ...credentials,
    }
    if (config.url !== null) return { url: config.url, socket, ...common }
    return { socket: { ...socket, host: config.host, port: config.port }, ...common }
}

/** Where `connection` is, for messages: never its password. */
function address(config: Frozen<RedisConnectionConfig>): string {
    if (config.url === null) return `${config.host}:${config.port}/${config.database}`
    try {
        const url = new URL(config.url)
        return url.protocol === 'unix:' ? url.pathname : `${url.hostname}:${url.port || 6379}/${config.database}`
    } catch {
        return 'REDIS_URL'
    }
}

export class RedisManager {
    readonly #config: Frozen<RedisConfig>
    readonly #basePath: string
    readonly #log: (message: string, values: Record<string, unknown>) => void
    readonly #clients = new Map<string, RedisClient>()
    #module: RedisModule | undefined

    constructor(options: {
        config: Frozen<RedisConfig>
        /** The application root: the `redis` package is looked up from there, as the application installs it. */
        basePath: string
        /** Where connection failures are written: one line when a connection fails, none while it keeps retrying. */
        log?: (message: string, values: Record<string, unknown>) => void
    }) {
        this.#config = options.config
        this.#basePath = options.basePath
        this.#log = options.log ?? (() => {})
    }

    /** The configured connection names. */
    names(): string[] {
        return Object.keys(this.#config.connections)
    }

    /** Whether the `redis` package can be loaded. */
    installed(): boolean {
        try {
            this.#load('Redis')
            return true
        } catch {
            return false
        }
    }

    /** The client of `name`, made and connected on first use. Commands sent while it connects wait for it. */
    connection(name = 'default', what = 'Redis'): RedisClient {
        const existing = this.#clients.get(name)
        if (existing !== undefined) return existing
        const config = this.#config.connections[name]
        if (config === undefined) throw new UnknownRedisConnectionError(name, this.names())
        const client = this.#load(what).createClient(clientOptions(name, config))
        let failing = false
        client.on('error', (error: Error) => {
            if (failing) return
            failing = true
            this.#log(`The Redis connection ${name} (${address(config)}) failed: ${error.message}. It is retrying.`, { connection: name })
        })
        client.on('ready', () => {
            failing = false
        })
        this.#clients.set(name, client)
        client.connect().catch(() => {})
        return client
    }

    /** Closes every client: pending commands finish first. */
    async close(): Promise<void> {
        const clients = [...this.#clients.values()]
        this.#clients.clear()
        await Promise.all(
            clients.map(async (client) => {
                if (client.isOpen) await client.close().catch(() => client.destroy())
                else client.destroy()
            }),
        )
    }

    #load(what: string): RedisModule {
        if (this.#module !== undefined) return this.#module
        const require = createRequire(join(this.#basePath, 'package.json'))
        try {
            this.#module = require('redis') as RedisModule
        } catch (error) {
            if ((error as { code?: string }).code === 'MODULE_NOT_FOUND') {
                try {
                    this.#module = createRequire(import.meta.url)('redis') as RedisModule
                } catch {
                    throw new MissingRedisPackageError(what)
                }
            } else throw error
        }
        return this.#module
    }
}

/** The application's Redis connections. */
export const redis = Object.freeze({
    /**
     * The node-redis client of a connection: `default` (REDIS_DB) unless named. It connects on first use and closes
     * when the application stops: `await redis.connection().set('key', 'value', { expiration: { type: 'EX', value: 60 } })`.
     */
    connection: (name = 'default'): RedisClient => currentApplication('redis.connection()').resolve(RedisManager).connection(name),
})
