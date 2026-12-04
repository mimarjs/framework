// A small connection pool shared by the drivers: at most `max` connections, created on demand, handed out first come
// first served, with a timeout for callers that wait. One pool implementation means one set of timeout and shutdown
// rules for every database.
import { MimarError } from '../errors/index.ts'
import { PoolTimeoutError } from './errors.ts'

export interface PoolOptions<C> {
    readonly name: string
    readonly max: number
    readonly timeoutMs: number
    create(): Promise<C>
    destroy(connection: C): Promise<void> | void
    /** Whether an idle connection can still be used (its server may have closed it). A dead one is destroyed. */
    validate?(connection: C): boolean
}

interface Waiter<C> {
    resolve(connection: C): void
    reject(error: unknown): void
}

/** Thrown by `acquire()` once the pool is closed. */
export class PoolClosedError extends MimarError {
    constructor(name: string) {
        super('E_POOL_CLOSED', `The database connection "${name}" is closed: the application is shutting down.`)
    }
}

export class GenericPool<C> {
    readonly #options: PoolOptions<C>
    readonly #idle: C[] = []
    readonly #waiters: Waiter<C>[] = []
    #open = 0
    #closed = false

    constructor(options: PoolOptions<C>) {
        this.#options = options
    }

    async acquire(signal?: AbortSignal): Promise<C> {
        if (this.#closed) throw new PoolClosedError(this.#options.name)
        signal?.throwIfAborted()
        for (let idle = this.#idle.pop(); idle !== undefined; idle = this.#idle.pop()) {
            if (this.#options.validate === undefined || this.#options.validate(idle)) return idle
            this.#open--
            void Promise.resolve(this.#options.destroy(idle)).catch(() => {})
        }
        if (this.#open < this.#options.max) {
            this.#open++
            try {
                return await this.#options.create()
            } catch (error) {
                this.#open--
                this.#wakeNext()
                throw error
            }
        }
        return new Promise<C>((resolve, reject) => {
            const timer = setTimeout(() => {
                remove()
                reject(new PoolTimeoutError(this.#options.name, this.#options.timeoutMs, this.#options.max))
            }, this.#options.timeoutMs)
            const onAbort = () => {
                remove()
                reject(signal?.reason)
            }
            const waiter: Waiter<C> = {
                resolve: (connection) => {
                    clearTimeout(timer)
                    signal?.removeEventListener('abort', onAbort)
                    resolve(connection)
                },
                reject: (error) => {
                    clearTimeout(timer)
                    signal?.removeEventListener('abort', onAbort)
                    reject(error)
                },
            }
            const remove = () => {
                clearTimeout(timer)
                signal?.removeEventListener('abort', onAbort)
                const index = this.#waiters.indexOf(waiter)
                if (index !== -1) this.#waiters.splice(index, 1)
            }
            signal?.addEventListener('abort', onAbort, { once: true })
            this.#waiters.push(waiter)
        })
    }

    /** Returns a connection. A broken one is destroyed and its place freed for a new connection. */
    release(connection: C, broken = false): void {
        if (broken || this.#closed) {
            this.#open--
            void Promise.resolve(this.#options.destroy(connection)).catch(() => {})
            this.#wakeNext()
            return
        }
        const waiter = this.#waiters.shift()
        if (waiter !== undefined) waiter.resolve(connection)
        else this.#idle.push(connection)
    }

    /** A waiter gets a new connection when a place frees up. */
    #wakeNext(): void {
        if (this.#closed || this.#waiters.length === 0 || this.#open >= this.#options.max) return
        const waiter = this.#waiters.shift()!
        this.#open++
        this.#options.create().then(waiter.resolve, (error: unknown) => {
            this.#open--
            waiter.reject(error)
            this.#wakeNext()
        })
    }

    stats(): { open: number; idle: number; waiting: number } {
        return { open: this.#open, idle: this.#idle.length, waiting: this.#waiters.length }
    }

    async close(): Promise<void> {
        if (this.#closed) return
        this.#closed = true
        for (const waiter of this.#waiters.splice(0)) waiter.reject(new PoolClosedError(this.#options.name))
        const idle = this.#idle.splice(0)
        this.#open -= idle.length
        await Promise.allSettled(idle.map((connection) => this.#options.destroy(connection)))
    }
}
