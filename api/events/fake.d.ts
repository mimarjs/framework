import type { AnyEvent, EventDefinition } from './event.ts';
/** One event the fake caught. */
export interface DispatchedEvent<P = unknown> {
    readonly event: EventDefinition<P>;
    readonly payload: P;
}
export declare class EventFake {
    #private;
    readonly events: DispatchedEvent[];
    record(event: AnyEvent, payload: unknown): void;
    /** The payloads `event` was dispatched with, in order. */
    dispatched<P>(event: EventDefinition<P>): P[];
    /** Fails unless `event` was dispatched (with a payload that passes `check`). */
    assertDispatched<P>(event: EventDefinition<P>, check?: (payload: P) => boolean): void;
    /** Fails unless `event` was dispatched exactly `times` times. */
    assertDispatchedTimes<P>(event: EventDefinition<P>, times: number): void;
    /** Fails if `event` was dispatched (with a payload that passes `check`). */
    assertNotDispatched<P>(event: EventDefinition<P>, check?: (payload: P) => boolean): void;
    /** Fails if any event was dispatched. */
    assertNothingDispatched(): void;
}
