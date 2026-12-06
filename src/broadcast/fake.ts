// The broadcast fake: `broadcast.fake()` records what would be broadcast instead of queueing it, for assertions.
import { AssertionError } from 'node:assert'
import type { AnyEvent } from '../events/index.ts'

/** One broadcast the fake caught. */
export interface RecordedBroadcast {
    /** The event's definition, or null for `broadcast.send()`. */
    readonly event: AnyEvent | null
    /** The event's name on the channels: `OrderShipped`. */
    readonly name: string
    /** The channels' full names: `private-orders.1`. */
    readonly channels: readonly string[]
    /** What subscribers would receive. */
    readonly data: Readonly<Record<string, unknown>>
    /** The socket left out, or null. */
    readonly socket: string | null
    /** The broadcast connection it would go through. */
    readonly connection: string
}

/** What an assertion names: an event's definition, or the name a broadcast goes out under. */
export type BroadcastTarget = AnyEvent | string

export type BroadcastCheck = (data: Readonly<Record<string, unknown>>, channels: readonly string[], broadcast: RecordedBroadcast) => boolean

export class BroadcastFake {
    readonly broadcasts: RecordedBroadcast[] = []

    record(broadcast: RecordedBroadcast): void {
        this.broadcasts.push(broadcast)
    }

    /** The broadcasts of an event, or under a name, in order. */
    broadcasted(target: BroadcastTarget): RecordedBroadcast[] {
        return this.broadcasts.filter((entry) => (typeof target === 'string' ? entry.name === target : entry.event === target))
    }

    #label(target: BroadcastTarget): string {
        return typeof target === 'string' ? `"${target}"` : `the event "${target.name}"`
    }

    #summary(): string {
        if (this.broadcasts.length === 0) return 'Nothing was broadcast.'
        const lines = this.broadcasts.map((entry) => `  "${entry.name}" on ${entry.channels.join(', ')}`)
        return `Broadcast:\n${lines.join('\n')}`
    }

    #fail(message: string, stack: (...args: never[]) => unknown): never {
        throw new AssertionError({ message: `${message}\n${this.#summary()}`, stackStartFn: stack })
    }

    /** Fails unless the event was broadcast (with data and channels that pass `check`). */
    assertBroadcast(target: BroadcastTarget, check?: BroadcastCheck): this {
        const found = this.broadcasted(target)
        if (found.length === 0) this.#fail(`Expected ${this.#label(target)} to be broadcast, but it was not.`, this.assertBroadcast)
        if (check !== undefined && !found.some((entry) => check(entry.data, entry.channels, entry))) {
            this.#fail(
                `${this.#label(target)} was broadcast ${found.length === 1 ? 'once' : `${found.length} times`}, but never with data and channels that pass the check.`,
                this.assertBroadcast,
            )
        }
        return this
    }

    /** Fails unless the event went out on this channel, by its full name: `private-orders.1`. */
    assertBroadcastOn(target: BroadcastTarget, channel: string): this {
        if (!this.broadcasted(target).some((entry) => entry.channels.includes(channel))) {
            this.#fail(`Expected ${this.#label(target)} to be broadcast on "${channel}", but it was not.`, this.assertBroadcastOn)
        }
        return this
    }

    /** Fails unless the event was broadcast exactly `times` times. */
    assertBroadcastTimes(target: BroadcastTarget, times: number): this {
        const count = this.broadcasted(target).length
        if (count !== times) {
            this.#fail(
                `Expected ${this.#label(target)} to be broadcast ${times} time(s), but it was broadcast ${count}.`,
                this.assertBroadcastTimes,
            )
        }
        return this
    }

    /** Fails if the event was broadcast (with data and channels that pass `check`). */
    assertNotBroadcast(target: BroadcastTarget, check?: BroadcastCheck): this {
        const found = this.broadcasted(target).filter((entry) => check === undefined || check(entry.data, entry.channels, entry))
        if (found.length > 0) {
            this.#fail(
                `Expected ${this.#label(target)} not to be broadcast${check === undefined ? '' : ' with data and channels like that'}, but it was.`,
                this.assertNotBroadcast,
            )
        }
        return this
    }

    /** Fails unless `times` broadcasts were made in all. */
    assertCount(times: number): this {
        if (this.broadcasts.length !== times) {
            this.#fail(`Expected ${times} broadcast(s), but there were ${this.broadcasts.length}.`, this.assertCount)
        }
        return this
    }

    /** Fails if anything was broadcast. */
    assertNothingBroadcast(): this {
        if (this.broadcasts.length > 0) this.#fail('Expected nothing to be broadcast.', this.assertNothingBroadcast)
        return this
    }
}
