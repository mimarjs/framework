// The events fake: `events.fake()` records dispatched events instead of running their listeners, for assertions.
import { AssertionError } from 'node:assert'
import type { AnyEvent, EventDefinition } from './event.ts'

/** One event the fake caught. */
export interface DispatchedEvent<P = unknown> {
    readonly event: EventDefinition<P>
    readonly payload: P
}

export class EventFake {
    readonly events: DispatchedEvent[] = []

    record(event: AnyEvent, payload: unknown): void {
        this.events.push({ event, payload })
    }

    /** The payloads `event` was dispatched with, in order. */
    dispatched<P>(event: EventDefinition<P>): P[] {
        return this.events.filter((entry) => entry.event === event).map((entry) => entry.payload as P)
    }

    #summary(): string {
        if (this.events.length === 0) return 'No events were dispatched.'
        const counts = new Map<string, number>()
        for (const entry of this.events) counts.set(entry.event.name, (counts.get(entry.event.name) ?? 0) + 1)
        return `Dispatched: ${[...counts].map(([name, count]) => (count === 1 ? `"${name}"` : `"${name}" ×${count}`)).join(', ')}.`
    }

    #fail(message: string, stack: (...args: never[]) => unknown): never {
        throw new AssertionError({ message: `${message} ${this.#summary()}`, stackStartFn: stack })
    }

    /** Fails unless `event` was dispatched (with a payload that passes `check`). */
    assertDispatched<P>(event: EventDefinition<P>, check?: (payload: P) => boolean): void {
        const payloads = this.dispatched(event)
        if (payloads.length === 0) this.#fail(`Expected the event "${event.name}" to be dispatched, but it was not.`, this.assertDispatched)
        if (check !== undefined && !payloads.some(check)) {
            this.#fail(
                `The event "${event.name}" was dispatched ${payloads.length === 1 ? 'once' : `${payloads.length} times`}, but no payload passed the check.`,
                this.assertDispatched,
            )
        }
    }

    /** Fails unless `event` was dispatched exactly `times` times. */
    assertDispatchedTimes<P>(event: EventDefinition<P>, times: number): void {
        const count = this.dispatched(event).length
        if (count !== times) {
            this.#fail(
                `Expected the event "${event.name}" to be dispatched ${times} time(s), but it was dispatched ${count}.`,
                this.assertDispatchedTimes,
            )
        }
    }

    /** Fails if `event` was dispatched (with a payload that passes `check`). */
    assertNotDispatched<P>(event: EventDefinition<P>, check?: (payload: P) => boolean): void {
        const payloads = this.dispatched(event)
        const matching = check === undefined ? payloads : payloads.filter(check)
        if (matching.length > 0) {
            this.#fail(
                `Expected the event "${event.name}" not to be dispatched${check === undefined ? '' : ' with a payload like that'}, but it was.`,
                this.assertNotDispatched,
            )
        }
    }

    /** Fails if any event was dispatched. */
    assertNothingDispatched(): void {
        if (this.events.length > 0) this.#fail('Expected no events to be dispatched.', this.assertNothingDispatched)
    }
}
