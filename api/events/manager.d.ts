import type { DatabaseConnection } from '../db/index.ts';
import { MimarError } from '../errors/index.ts';
import { type AnyJob, type JobDispatcher } from '../queue/index.ts';
import { type ScopeApplication } from '../scope/index.ts';
import type { DispatchOptions, EventBroadcaster } from './broadcast.ts';
import { type AnyEvent, EventDispatcher } from './event.ts';
import { EventFake } from './fake.ts';
import type { AnyListener } from './listener.ts';
/** Thrown when an event is dispatched on an application that has not registered it. */
export declare class UnregisteredEventError extends MimarError {
    constructor(name: string, helper: string);
}
/** A listener as the application registered it: where it came from, and the job that runs it when it is queued. */
export interface RegisteredListener {
    readonly listener: AnyListener;
    readonly source: string;
    readonly job: AnyJob | null;
}
export interface EventManagerOptions {
    readonly app: ScopeApplication;
    /** The queue, which dispatches queued listeners. */
    readonly jobs: () => JobDispatcher;
    /** The default database connection, whose transaction events wait for. Throws when there is none. */
    readonly database: () => DatabaseConnection;
    /** The broadcaster, for events that broadcast. */
    readonly broadcaster?: () => EventBroadcaster;
}
export declare class EventManager extends EventDispatcher {
    #private;
    constructor(options: EventManagerOptions);
    /** Registers an event; gives a problem when another event has its name. */
    registerEvent(event: AnyEvent, source: string): string | null;
    /**
     * Registers a listener after the events. Gives the job a queued listener runs as, for the queue to register, or a
     * problem: an event that is not registered, or a queued listener added with app.add() without a name.
     */
    registerListener(listener: AnyListener, source: string): {
        job: AnyJob | null;
    } | {
        code: string;
        problem: string;
    };
    /** The events registered, with where each came from. */
    events(): readonly {
        readonly event: AnyEvent;
        readonly source: string;
    }[];
    /** The listeners of an event, in the order they run. */
    listenersOf(event: AnyEvent): readonly RegisteredListener[];
    /** Whether dispatching the event would do anything: it has listeners, or the fake catches it. */
    listening(event: AnyEvent): boolean;
    /** Catches dispatched events instead of running their listeners, for the rest of the test. */
    fake(only?: readonly AnyEvent[]): EventFake;
    dispatch(event: AnyEvent, payload: unknown, helper: string, options?: DispatchOptions): Promise<void>;
    dispatchLater(event: AnyEvent, payload: unknown, helper: string, options?: DispatchOptions): void;
}
