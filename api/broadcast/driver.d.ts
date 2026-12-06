import type { BroadcastConnectionConfig } from '../config/index.ts';
import { MimarError } from '../errors/index.ts';
import type { DurationInput } from '../support/index.ts';
import { PusherClient } from './pusher.ts';
import { type ChannelAuth } from './signature.ts';
/** One broadcast, as a driver publishes it. */
export interface BroadcastMessage {
    /** The channels' full names: `private-orders.1`. */
    readonly channels: readonly string[];
    /** The event's name on the channels: `OrderShipped`. */
    readonly event: string;
    /** What subscribers receive. */
    readonly data: Readonly<Record<string, unknown>>;
    /** The socket left out (`{ toOthers: true }`), or null. */
    readonly socket: string | null;
}
/** Where broadcasts go. Register your own with `app.broadcast().extend(name, factory)`. */
export interface BroadcastDriver {
    publish(message: BroadcastMessage): Promise<void>;
    /** Signs a subscription to a private or presence channel. A driver without it answers the auth endpoint with `{}`. */
    authorize?(socketId: string, channel: string, channelData?: string): ChannelAuth;
    /** The most bytes of JSON data one broadcast may carry, checked when it is dispatched. */
    readonly maxData?: number;
}
/** What a driver's factory receives. */
export interface BroadcastDriverContext {
    /** The connection's name: `reverb`. */
    readonly name: string;
    readonly config: Readonly<BroadcastConnectionConfig>;
    /** Writes a line to the application's log. */
    readonly log: (message: string, values: Record<string, unknown>) => void;
    /** Seconds since the epoch. */
    readonly now: () => number;
}
export type BroadcastDriverFactory = (context: BroadcastDriverContext) => BroadcastDriver;
/** `812 bytes`, `10 KB`, `12.3 KB`. */
export declare function formatBytes(size: number): string;
/** Thrown when a broadcast's data is larger than its connection takes. */
export declare class BroadcastTooLargeError extends MimarError {
    constructor(event: string, connection: string, size: number, limit: number);
}
/** Thrown when a connection's settings cannot work. */
export declare class BroadcastConfigError extends MimarError {
    constructor(message: string);
}
/** Drops every broadcast: the default, until a connection is chosen. */
export declare class NullBroadcastDriver implements BroadcastDriver {
    publish(): Promise<void>;
}
/** Writes each broadcast to the log, for development. */
export declare class LogBroadcastDriver implements BroadcastDriver {
    #private;
    constructor(log: BroadcastDriverContext['log']);
    publish(message: BroadcastMessage): Promise<void>;
}
/** The settings of a `reverb` or `pusher` connection. */
export interface PusherSettings {
    readonly appId: string;
    readonly key: string;
    readonly secret: string;
    /** `https://api-mt1.pusher.com`, `http://localhost:8080`. */
    readonly url: string;
    /** How long a request may take: `10 seconds`. */
    readonly timeout?: DurationInput;
    /** The most bytes of data one broadcast carries. Default 10 KB, Pusher's limit. */
    readonly maxData?: number;
}
/** Publishes through the Pusher HTTP API: Pusher Channels, Laravel Reverb, and any server that speaks it. */
export declare class PusherBroadcastDriver implements BroadcastDriver {
    #private;
    readonly client: PusherClient;
    readonly maxData: number;
    constructor(settings: PusherSettings, now: () => number);
    publish(message: BroadcastMessage): Promise<void>;
    authorize(socketId: string, channel: string, channelData?: string): ChannelAuth;
}
/** The settings of a `reverb` or `pusher` connection from its configuration, or what is missing. */
export declare function pusherSettings(name: string, config: Readonly<BroadcastConnectionConfig>): PusherSettings | string;
/** The built-in drivers, by name. */
export declare const builtInBroadcastDrivers: Readonly<Record<string, BroadcastDriverFactory>>;
