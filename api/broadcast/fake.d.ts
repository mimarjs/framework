import type { AnyEvent } from '../events/index.ts';
/** One broadcast the fake caught. */
export interface RecordedBroadcast {
    /** The event's definition, or null for `broadcast.send()`. */
    readonly event: AnyEvent | null;
    /** The event's name on the channels: `OrderShipped`. */
    readonly name: string;
    /** The channels' full names: `private-orders.1`. */
    readonly channels: readonly string[];
    /** What subscribers would receive. */
    readonly data: Readonly<Record<string, unknown>>;
    /** The socket left out, or null. */
    readonly socket: string | null;
    /** The broadcast connection it would go through. */
    readonly connection: string;
}
/** What an assertion names: an event's definition, or the name a broadcast goes out under. */
export type BroadcastTarget = AnyEvent | string;
export type BroadcastCheck = (data: Readonly<Record<string, unknown>>, channels: readonly string[], broadcast: RecordedBroadcast) => boolean;
export declare class BroadcastFake {
    #private;
    readonly broadcasts: RecordedBroadcast[];
    record(broadcast: RecordedBroadcast): void;
    /** The broadcasts of an event, or under a name, in order. */
    broadcasted(target: BroadcastTarget): RecordedBroadcast[];
    /** Fails unless the event was broadcast (with data and channels that pass `check`). */
    assertBroadcast(target: BroadcastTarget, check?: BroadcastCheck): this;
    /** Fails unless the event went out on this channel, by its full name: `private-orders.1`. */
    assertBroadcastOn(target: BroadcastTarget, channel: string): this;
    /** Fails unless the event was broadcast exactly `times` times. */
    assertBroadcastTimes(target: BroadcastTarget, times: number): this;
    /** Fails if the event was broadcast (with data and channels that pass `check`). */
    assertNotBroadcast(target: BroadcastTarget, check?: BroadcastCheck): this;
    /** Fails unless `times` broadcasts were made in all. */
    assertCount(times: number): this;
    /** Fails if anything was broadcast. */
    assertNothingBroadcast(): this;
}
