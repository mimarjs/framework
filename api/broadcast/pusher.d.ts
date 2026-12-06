import { MimarError } from '../errors/index.ts';
import type { DurationInput } from '../support/index.ts';
/** Where a Pusher-compatible server is, and the app it publishes for. */
export interface PusherClientOptions {
    readonly appId: string;
    readonly key: string;
    readonly secret: string;
    /** `https://api-mt1.pusher.com`, `http://localhost:8080`: scheme, host and port. */
    readonly url: string;
    /** How long a request may take. Default 10 seconds. */
    readonly timeout?: DurationInput;
    /** Seconds since the epoch, for the signature. */
    readonly now: () => number;
}
/** One event of a batch: `client.triggerBatch([{ channel, name, data }])`. */
export interface PusherBatchEvent {
    readonly channel: string;
    readonly name: string;
    /** The data, as the JSON text subscribers receive. */
    readonly data: string;
    readonly socketId?: string;
}
/** What the server knows of a channel. */
export interface PusherChannelInfo {
    readonly occupied?: boolean;
    readonly user_count?: number;
    readonly subscription_count?: number;
}
/** Thrown when the server refuses a request; `permanent` says whether trying again cannot help. */
export declare class BroadcastRejectedError extends MimarError {
    readonly status: number;
    readonly body: string;
    /** A refusal of the request itself (a 4xx but 429), which another attempt would get again. */
    readonly permanent: boolean;
    constructor(host: string, status: number, body: string);
}
/** A client of the Pusher HTTP API, for one app. */
export declare class PusherClient {
    #private;
    constructor(options: PusherClientOptions);
    /** The app's key, which browsers connect with. */
    get key(): string;
    /** Publishes one event on channels, leaving out `socketId`; more than 100 channels go in several requests. */
    trigger(channels: readonly string[], name: string, data: string, options?: {
        readonly socketId?: string | null;
    }): Promise<void>;
    /** Publishes several events, ten to a request. */
    triggerBatch(events: readonly PusherBatchEvent[]): Promise<void>;
    /** The occupied channels, by name: all, or those starting with `prefix`; `info: ['user_count']` for presence channels. */
    channels(options?: {
        readonly prefix?: string;
        readonly info?: readonly string[];
    }): Promise<Record<string, PusherChannelInfo>>;
    /** One channel: whether it is occupied, and with `info`, its user and subscription counts. */
    channel(name: string, info?: readonly string[]): Promise<PusherChannelInfo>;
    /** The users on a presence channel. */
    users(name: string): Promise<readonly {
        readonly id: string;
    }[]>;
}
