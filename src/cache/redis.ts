// The `redis` cache store, on the `cache` Redis connection (REDIS_CACHE_DB). Redis expires entries and locks itself,
// by its own clock. Lock keys start with `mimar-lock:`, apart from the cache's keys, so flushing the cache leaves the
// locks of running work alone. Steps that read before they write run as Lua scripts, which Redis runs atomically.
import type { RedisClient } from '../redis/index.ts'
import type { CacheStore } from './store.ts'

const lockPrefix = 'mimar-lock:'

/** Takes the lock if it is free; extends it if the owner holds it already. */
const acquireScript = `
if redis.call('get', KEYS[1]) == ARGV[1] then
    redis.call('pexpire', KEYS[1], ARGV[2])
    return 1
end
if redis.call('set', KEYS[1], ARGV[1], 'NX', 'PX', ARGV[2]) then
    return 1
end
return 0`

const refreshScript = `
if redis.call('get', KEYS[1]) == ARGV[1] then
    return redis.call('pexpire', KEYS[1], ARGV[2])
end
return 0`

const releaseScript = `
if redis.call('get', KEYS[1]) == ARGV[1] then
    return redis.call('del', KEYS[1])
end
return 0`

/** A glob pattern matching the keys that start with `prefix`. */
function startingWith(prefix: string): string {
    return `${prefix.replace(/[*?[\]\\]/g, (character) => `\\${character}`)}*`
}

/** A time to live Redis takes: whole milliseconds, at least one. */
function lifetime(ttl: number): string {
    return String(Math.max(1, Math.round(ttl)))
}

export class RedisCacheStore implements CacheStore {
    readonly #client: () => RedisClient

    /** `client` is called on every command, so the connection is made on first use. */
    constructor(client: () => RedisClient) {
        this.#client = client
    }

    #send<T>(args: string[]): Promise<T> {
        return this.#client().sendCommand<T>(args)
    }

    #script(script: string, key: string, ...args: string[]): Promise<number> {
        return this.#send<number>(['EVAL', script, '1', key, ...args])
    }

    async get(key: string): Promise<string | null> {
        const value = await this.#send<string | null>(['GET', key])
        return value === null ? null : String(value)
    }

    async many(keys: readonly string[]): Promise<(string | null)[]> {
        if (keys.length === 0) return []
        const values = await this.#send<(string | null)[]>(['MGET', ...keys])
        return values.map((value) => (value === null ? null : String(value)))
    }

    async put(key: string, value: string, ttl: number | null): Promise<void> {
        await this.#send(ttl === null ? ['SET', key, value] : ['SET', key, value, 'PX', lifetime(ttl)])
    }

    async add(key: string, value: string, ttl: number | null): Promise<boolean> {
        const reply = await this.#send<string | null>(
            ttl === null ? ['SET', key, value, 'NX'] : ['SET', key, value, 'NX', 'PX', lifetime(ttl)],
        )
        return reply !== null
    }

    async increment(key: string, by: number): Promise<number | null> {
        try {
            const total = Number(await this.#send<number>(['INCRBY', key, String(by)]))
            return Number.isSafeInteger(total) ? total : null
        } catch (error) {
            // Redis refuses INCRBY on a value that is not a whole number, and on one that would overflow.
            if (/not an integer|out of range|overflow/i.test((error as Error).message)) return null
            throw error
        }
    }

    async forget(key: string): Promise<boolean> {
        return Number(await this.#send<number>(['DEL', key])) > 0
    }

    async flush(prefix: string): Promise<void> {
        const pattern = startingWith(prefix)
        let cursor = '0'
        do {
            const [next, keys] = await this.#send<[string, string[]]>(['SCAN', cursor, 'MATCH', pattern, 'COUNT', '1000'])
            cursor = String(next)
            const values = keys.map(String).filter((key) => !key.startsWith(lockPrefix))
            if (values.length > 0) await this.#send(['UNLINK', ...values])
        } while (cursor !== '0')
    }

    async acquireLock(name: string, owner: string, ttl: number): Promise<boolean> {
        return Number(await this.#script(acquireScript, lockPrefix + name, owner, lifetime(ttl))) === 1
    }

    async refreshLock(name: string, owner: string, ttl: number): Promise<boolean> {
        return Number(await this.#script(refreshScript, lockPrefix + name, owner, lifetime(ttl))) === 1
    }

    async releaseLock(name: string, owner: string): Promise<boolean> {
        return Number(await this.#script(releaseScript, lockPrefix + name, owner)) === 1
    }

    async lockOwner(name: string): Promise<string | null> {
        const owner = await this.#send<string | null>(['GET', lockPrefix + name])
        return owner === null ? null : String(owner)
    }
}
