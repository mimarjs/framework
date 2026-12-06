// The application's events: the events and listeners it registered (found in app/events/ and app/listeners/, or
// added with app.add()), and the dispatch that runs them. Listeners run one after another in a fixed order; inside a
// database transaction they wait for it to commit, unless one asks to run at dispatch. An event that broadcasts is
// handed to the broadcaster first, which queues it (the queue waits for the commit too).
import type { DatabaseConnection } from '../db/index.ts'
import { MimarError } from '../errors/index.ts'
import { type AnyJob, defineJob, type JobDispatcher } from '../queue/index.ts'
import { currentScope, defer, type ScopeApplication } from '../scope/index.ts'
import type { DispatchOptions, EventBroadcaster } from './broadcast.ts'
import { type AnyEvent, broadcastOf, checkEventPayload, EventDispatcher } from './event.ts'
import { EventFake } from './fake.ts'
import type { AnyListener } from './listener.ts'

/** Thrown when an event is dispatched on an application that has not registered it. */
export class UnregisteredEventError extends MimarError {
    constructor(name: string, helper: string) {
        super(
            'E_UNREGISTERED_EVENT',
            `The event "${name}" is not registered on this application, so ${helper} cannot run its listeners. Export it from a file of app/events/, or add it with app.add() in a provider.`,
        )
    }
}

/** A listener as the application registered it: where it came from, and the job that runs it when it is queued. */
export interface RegisteredListener {
    readonly listener: AnyListener
    readonly source: string
    readonly job: AnyJob | null
}

export interface EventManagerOptions {
    readonly app: ScopeApplication
    /** The queue, which dispatches queued listeners. */
    readonly jobs: () => JobDispatcher
    /** The default database connection, whose transaction events wait for. Throws when there is none. */
    readonly database: () => DatabaseConnection
    /** The broadcaster, for events that broadcast. */
    readonly broadcaster?: () => EventBroadcaster
}

export class EventManager extends EventDispatcher {
    readonly #options: EventManagerOptions
    readonly #events = new Map<string, { event: AnyEvent; source: string }>()
    readonly #listeners = new Map<AnyEvent, RegisteredListener[]>()
    /** Names two events share: their listeners are not checked again, the duplicate being the problem. */
    readonly #duplicated = new Set<string>()
    #fake: { fake: EventFake; only: ReadonlySet<AnyEvent> | null } | null = null

    constructor(options: EventManagerOptions) {
        super()
        this.#options = options
    }

    /** Registers an event; gives a problem when another event has its name. */
    registerEvent(event: AnyEvent, source: string): string | null {
        const earlier = this.#events.get(event.name)
        if (earlier === undefined) {
            this.#events.set(event.name, { event, source })
            return null
        }
        if (earlier.event === event) return null
        this.#duplicated.add(event.name)
        return `Two events are named "${event.name}":\n  ${earlier.source}\n  ${source}`
    }

    /**
     * Registers a listener after the events. Gives the job a queued listener runs as, for the queue to register, or a
     * problem: an event that is not registered, or a queued listener added with app.add() without a name.
     */
    registerListener(listener: AnyListener, source: string): { job: AnyJob | null } | { code: string; problem: string } {
        const { event } = listener
        const listed = this.#listeners.get(event) ?? []
        if (listed.some((entry) => entry.listener === listener)) return { job: null }
        if (event.model === null && this.#events.get(event.name)?.event !== event) {
            if (this.#duplicated.has(event.name)) return { job: null }
            return {
                code: 'E_UNREGISTERED_EVENT',
                problem: `${source} listens to the event "${event.name}", which is not registered. Export the event from a file of app/events/, or add it with app.add() in a provider.`,
            }
        }
        let job: AnyJob | null = null
        if (listener.queued) {
            const at = /^(.*\.ts) (\S+)$/.exec(source)
            const id = listener.options.name ?? (at === null ? null : `${at[1]}#${at[2]}`)
            if (id === null) {
                return {
                    code: 'E_LISTENER_NAME',
                    problem: `A queued listener of "${event.name}" was added with app.add() without a name. Give it one, which names its job: listen(${event.name}, handler, { queue: true, name: 'send-receipt' }).`,
                }
            }
            const { queue, connection, tries, backoff, timeout, retryUntil } = listener.options
            job = defineJob({
                name: `listener:${event.name}:${id}`,
                ...(typeof queue === 'string' ? { queue } : {}),
                ...(connection === undefined ? {} : { connection }),
                ...(tries === undefined ? {} : { tries }),
                ...(backoff === undefined ? {} : { backoff }),
                ...(timeout === undefined ? {} : { timeout }),
                ...(retryUntil === undefined ? {} : { retryUntil }),
                async handle(payload: unknown) {
                    await listener.handle(payload)
                },
            })
        }
        listed.push({ listener, source, job })
        this.#listeners.set(event, listed)
        return { job }
    }

    /** The events registered, with where each came from. */
    events(): readonly { readonly event: AnyEvent; readonly source: string }[] {
        return [...this.#events.values()]
    }

    /** The listeners of an event, in the order they run. */
    listenersOf(event: AnyEvent): readonly RegisteredListener[] {
        return this.#listeners.get(event) ?? []
    }

    /** Whether dispatching the event would do anything: it has listeners, or the fake catches it. */
    listening(event: AnyEvent): boolean {
        return (
            (this.#listeners.get(event)?.length ?? 0) > 0 ||
            this.#faked(event) ||
            (event.broadcast !== null && this.#options.broadcaster !== undefined)
        )
    }

    /** Catches dispatched events instead of running their listeners, for the rest of the test. */
    fake(only?: readonly AnyEvent[]): EventFake {
        const fake = new EventFake()
        this.#fake = { fake, only: only === undefined ? null : new Set(only) }
        return fake
    }

    #faked(event: AnyEvent): boolean {
        return this.#fake !== null && (this.#fake.only === null || this.#fake.only.has(event))
    }

    #check(event: AnyEvent, payload: unknown, helper: string): void {
        if (event.model === null) {
            if (this.#events.get(event.name)?.event !== event) throw new UnregisteredEventError(event.name, helper)
            checkEventPayload(event.name, payload)
        }
    }

    async dispatch(event: AnyEvent, payload: unknown, helper: string, options: DispatchOptions = {}): Promise<void> {
        this.#check(event, payload, helper)
        return this.#dispatch(event, payload, helper, this.#socket(event, options))
    }

    async #dispatch(event: AnyEvent, payload: unknown, helper: string, socket: string | null): Promise<void> {
        const fake = this.#faked(event) ? this.#fake!.fake : null
        const listeners = this.#listeners.get(event) ?? []
        const broadcast = fake === null ? broadcastOf(event) : null
        if (fake === null && listeners.length === 0 && broadcast === null) return
        const transaction = this.#transaction()
        if (fake !== null) {
            if (transaction === null) fake.record(event, payload)
            else await transaction.afterCommit(() => fake.record(event, payload))
            return
        }
        if (broadcast !== null && this.#options.broadcaster !== undefined) {
            await this.#options.broadcaster().broadcast(event, broadcast, payload, socket, helper)
        }
        if (listeners.length === 0) return
        if (transaction === null) return this.#run(listeners, payload, helper, false)
        const now = listeners.filter((entry) => entry.listener.options.atDispatch === true)
        const later = listeners.filter((entry) => entry.listener.options.atDispatch !== true)
        if (now.length > 0) await this.#run(now, payload, helper, true)
        if (later.length === 0) return
        await transaction.afterCommit(() =>
            this.#run(later, payload, helper, false).catch((error: unknown) => {
                this.#options.app.report(error, { during: `the listeners of the event "${event.name}", after the transaction committed` })
            }),
        )
    }

    dispatchLater(event: AnyEvent, payload: unknown, helper: string, options: DispatchOptions = {}): void {
        this.#check(event, payload, helper)
        const socket = this.#socket(event, options)
        defer(() => this.#dispatch(event, payload, helper, socket))
    }

    /** The socket `{ toOthers: true }` leaves out, read when the event is dispatched. */
    #socket(event: AnyEvent, options: DispatchOptions): string | null {
        if (options.toOthers !== true || event.broadcast === null || this.#options.broadcaster === undefined) return null
        return this.#options.broadcaster().socket()
    }

    /** Runs listeners in order: an inline one is awaited, a queued one dispatched. The first error stops the rest. */
    async #run(listeners: readonly RegisteredListener[], payload: unknown, helper: string, atDispatch: boolean): Promise<void> {
        for (const { listener, job } of listeners) {
            if (job === null) await listener.handle(payload)
            else
                await this.#options.jobs().prepare(job, payload, helper)({
                    delay: 0,
                    queue: null,
                    connection: null,
                    beforeCommit: atDispatch,
                })
        }
    }

    /** The default connection when it is in a transaction in this unit of work, or null. */
    #transaction(): DatabaseConnection | null {
        if (currentScope() === undefined) return null
        let connection: DatabaseConnection
        try {
            connection = this.#options.database()
        } catch {
            return null
        }
        return connection.inTransaction() ? connection : null
    }
}
