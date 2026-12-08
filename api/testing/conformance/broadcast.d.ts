import type { BroadcastDriver, ChannelAuth } from '../../broadcast/index.ts';
/** One broadcast as the service received it, on one channel. */
export interface ReceivedBroadcast {
    readonly channel: string;
    readonly event: string;
    /** The data, as subscribers receive it (parsed when the service carries it as JSON text). */
    readonly data: unknown;
    /** The socket left out, or null. */
    readonly socket: string | null;
}
export interface BroadcastDriverHarness {
    readonly driver: BroadcastDriver;
    /** What the service received since the harness was made, oldest first, one entry per channel. */
    received(): Promise<readonly ReceivedBroadcast[]>;
    /** Whether the service accepts `auth` for a subscription by `socketId` to `channel`. Needed when the driver signs subscriptions. */
    accepts?(auth: ChannelAuth, socketId: string, channel: string): boolean;
    /** Runs a publish where the driver works, such as inside an application's scope for one that uses the HTTP client. */
    run?<T>(work: () => Promise<T>): Promise<T>;
    /** Releases what the harness holds, after each test. */
    close?(): Promise<void>;
}
/** Runs the broadcast driver conformance suite: `testBroadcastDriver('ably', () => ({ driver, received }))`. */
export declare function testBroadcastDriver(name: string, setup: () => BroadcastDriverHarness | Promise<BroadcastDriverHarness>): void;
