// The `redis` driver, in Laravel's layout: per queue, a list of waiting jobs (`<prefix><queue>`), a sorted set of
// delayed jobs scored by when they are due (`:delayed`), a sorted set of reserved jobs scored by when their reservation
// runs out (`:reserved`), and a list with one entry per waiting job that a worker can block on (`:notify`). Each step
// that reads before it writes is a Lua script, which Redis runs atomically, so two workers never take one job.
//
// A stored job is `<attempts>:<id>:<envelope>`. Reserving one counts the attempt into the stored text, so a reservation
// is known by that text: a worker whose job was reserved again after QUEUE_RETRY_AFTER holds an older text, and its
// ack or release finds nothing. Times are epoch milliseconds from the application's clock, never Redis's own.
import { randomUUID } from 'node:crypto'
import type { RedisClient } from '../redis/index.ts'
import type { Clock } from '../support/index.ts'
import type { PopOptions, QueueDriver, ReservedJob } from './driver.ts'

/** Moves due delayed jobs and lost reservations onto the list, then reserves up to ARGV[3] jobs until ARGV[2]. */
const popScript = `
local function migrate(from)
    local due = redis.call('zrangebyscore', from, '-inf', ARGV[1], 'limit', 0, 1000)
    if #due == 0 then return end
    redis.call('zremrangebyrank', from, 0, #due - 1)
    for i = 1, #due, 100 do
        local last = math.min(i + 99, #due)
        redis.call('rpush', KEYS[1], unpack(due, i, last))
        for _ = i, last do redis.call('rpush', KEYS[4], 1) end
    end
end
migrate(KEYS[2])
migrate(KEYS[3])
local taken = {}
for _ = 1, tonumber(ARGV[3]) do
    local job = redis.call('lpop', KEYS[1])
    if not job then break end
    local colon = string.find(job, ':', 1, true)
    local reserved = tostring(tonumber(string.sub(job, 1, colon - 1)) + 1) .. string.sub(job, colon)
    redis.call('zadd', KEYS[3], ARGV[2], reserved)
    redis.call('lpop', KEYS[4])
    taken[#taken + 1] = reserved
end
return taken`

/** Pushes the jobs in ARGV onto the list, with a notification each. */
const pushScript = `
for i = 1, #ARGV, 100 do
    local last = math.min(i + 99, #ARGV)
    redis.call('rpush', KEYS[1], unpack(ARGV, i, last))
    for _ = i, last do redis.call('rpush', KEYS[2], 1) end
end
return #ARGV`

/** Moves a reservation to the delayed set, rewritten, if it is still held. */
const releaseScript = `
if redis.call('zrem', KEYS[1], ARGV[1]) == 1 then
    redis.call('zadd', KEYS[2], ARGV[2], ARGV[3])
    return 1
end
return 0`

const sizeScript = `return redis.call('llen', KEYS[1]) + redis.call('zcard', KEYS[2]) + redis.call('zcard', KEYS[3])`

/** Removes the waiting and delayed jobs; reserved ones stay, for their workers to finish. */
const clearScript = `
local size = redis.call('llen', KEYS[1]) + redis.call('zcard', KEYS[2])
redis.call('del', KEYS[1], KEYS[2], KEYS[3])
return size`

export interface RedisQueueDriverOptions {
    /** The Redis client, looked up on every call, so the connection is made on first use. */
    readonly client: () => RedisClient
    /** Put before each queue's name in its keys: `myapp-queues:` gives `myapp-queues:default`. */
    readonly prefix: string
    readonly clock: Clock
    /** Milliseconds after which a reserved job is due again. */
    readonly retryAfter: number
    /** Milliseconds a worker that found no job waits on Redis for one to arrive, or 0 to return at once. */
    readonly blockFor?: number
}

function stored(attempts: number, id: string, envelope: string): string {
    return `${attempts}:${id}:${envelope}`
}

export class RedisQueueDriver implements QueueDriver {
    readonly #client: () => RedisClient
    readonly #prefix: string
    readonly #clock: Clock
    readonly #retryAfter: number
    readonly #blockFor: number
    #blocking: RedisClient | null = null

    constructor(options: RedisQueueDriverOptions) {
        this.#client = options.client
        this.#prefix = options.prefix
        this.#clock = options.clock
        this.#retryAfter = options.retryAfter
        this.#blockFor = options.blockFor ?? 0
    }

    #now(): number {
        return this.#clock.now().epochMilliseconds
    }

    #keys(queue: string) {
        const list = this.#prefix + queue
        return { list, delayed: `${list}:delayed`, reserved: `${list}:reserved`, notify: `${list}:notify` }
    }

    #send<T>(args: string[]): Promise<T> {
        return this.#client().sendCommand<T>(args)
    }

    #eval<T>(script: string, keys: readonly string[], args: readonly string[]): Promise<T> {
        return this.#send<T>(['EVAL', script, String(keys.length), ...keys, ...args])
    }

    async push(queue: string, envelope: string, delay: number): Promise<void> {
        const keys = this.#keys(queue)
        const job = stored(0, randomUUID(), envelope)
        if (delay > 0) await this.#send(['ZADD', keys.delayed, String(this.#now() + delay), job])
        else await this.#eval(pushScript, [keys.list, keys.notify], [job])
    }

    async pushMany(queue: string, envelopes: readonly string[]): Promise<void> {
        if (envelopes.length === 0) return
        const keys = this.#keys(queue)
        // Lua's unpack() has a limit on its arguments, so very long lists go in parts.
        for (let start = 0; start < envelopes.length; start += 1000) {
            const jobs = envelopes.slice(start, start + 1000).map((envelope) => stored(0, randomUUID(), envelope))
            await this.#eval(pushScript, [keys.list, keys.notify], jobs)
        }
    }

    async pop(queues: readonly string[], count: number, options: PopOptions = {}): Promise<ReservedJob[]> {
        const taken = await this.#take(queues, count)
        const signal = options.signal
        if (taken.length > 0 || options.wait !== true || this.#blockFor <= 0 || queues.length === 0 || count < 1 || signal?.aborted) {
            return taken
        }
        // Wait on Redis until a job is pushed to one of the queues, then take what is there.
        if (!(await this.#block(queues, signal))) return []
        return this.#take(queues, count)
    }

    async #take(queues: readonly string[], count: number): Promise<ReservedJob[]> {
        if (count < 1 || queues.length === 0) return []
        const now = this.#now()
        const reserved: ReservedJob[] = []
        for (const queue of queues) {
            const wanted = count - reserved.length
            if (wanted <= 0) break
            const keys = this.#keys(queue)
            const jobs = await this.#eval<string[]>(
                popScript,
                [keys.list, keys.delayed, keys.reserved, keys.notify],
                [String(now), String(now + this.#retryAfter), String(wanted)],
            )
            for (const job of jobs.map(String)) {
                const first = job.indexOf(':')
                const second = job.indexOf(':', first + 1)
                reserved.push({
                    id: job.slice(first + 1, second),
                    queue,
                    envelope: job.slice(second + 1),
                    attempts: Number(job.slice(0, first)),
                })
            }
        }
        return reserved
    }

    /** Blocks on the queues' notification lists for at most blockFor; true when a job arrived. */
    async #block(queues: readonly string[], signal?: AbortSignal): Promise<boolean> {
        // A blocking command holds its connection, so it gets one of its own.
        if (this.#blocking === null) {
            this.#blocking = this.#client().duplicate()
            this.#blocking.on('error', () => {})
            await this.#blocking.connect()
        }
        const client = this.#blocking
        const abort = () => {
            if (this.#blocking === client) this.#blocking = null
            client.destroy()
        }
        signal?.addEventListener('abort', abort, { once: true })
        try {
            const keys = queues.map((queue) => this.#keys(queue).notify)
            const reply = await client.sendCommand(['BLPOP', ...keys, String(this.#blockFor / 1000)])
            return reply !== null
        } catch (error) {
            if (signal?.aborted) return false
            throw error
        } finally {
            signal?.removeEventListener('abort', abort)
        }
    }

    async ack(job: ReservedJob): Promise<void> {
        await this.#send(['ZREM', this.#keys(job.queue).reserved, stored(job.attempts, job.id, job.envelope)])
    }

    async release(job: ReservedJob, delay: number, envelope: string): Promise<void> {
        const keys = this.#keys(job.queue)
        await this.#eval(
            releaseScript,
            [keys.reserved, keys.delayed],
            [stored(job.attempts, job.id, job.envelope), String(this.#now() + Math.max(0, delay)), stored(job.attempts, job.id, envelope)],
        )
    }

    async size(queue: string): Promise<number> {
        const keys = this.#keys(queue)
        return Number(await this.#eval<number>(sizeScript, [keys.list, keys.delayed, keys.reserved], []))
    }

    async clear(queue: string): Promise<number> {
        const keys = this.#keys(queue)
        return Number(await this.#eval<number>(clearScript, [keys.list, keys.delayed, keys.notify], []))
    }

    async close(): Promise<void> {
        const blocking = this.#blocking
        this.#blocking = null
        blocking?.destroy()
    }
}
