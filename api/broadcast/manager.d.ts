import diagnostics from 'node:diagnostics_channel';
import type { BroadcastConfig } from '../config/index.ts';
import type { DatabaseConnection } from '../db/index.ts';
import { MimarError } from '../errors/index.ts';
import { type AnyEventBroadcast, type BroadcastChannel, EventBroadcaster } from '../events/index.ts';
import { HttpRequest, type HttpResponse } from '../http/index.ts';
import { type JobContext, type JobDispatcher } from '../queue/index.ts';
import type { Clock, Frozen } from '../support/index.ts';
import { ChannelRegistry } from './channels.ts';
import { type BroadcastDriver, type BroadcastDriverFactory } from './driver.ts';
import { BroadcastFake } from './fake.ts';
/** What the `mimar:broadcast.publish` channel publishes for each broadcast sent through a connection's driver. */
export interface BroadcastPublishEvent {
    readonly connection: string;
    readonly event: string;
    readonly channels: readonly string[];
}
/** Traces every broadcast publish: subscribe with `diagnostics.tracingChannel('mimar:broadcast.publish')`. */
export declare const broadcastPublishChannel: diagnostics.TracingChannel<BroadcastPublishEvent, BroadcastPublishEvent>;
export interface BroadcastManagerOptions {
    readonly config: Frozen<BroadcastConfig>;
    /** Drivers registered with `app.broadcast().extend()`. */
    readonly drivers: ReadonlyMap<string, BroadcastDriverFactory>;
    /** Writes a line to the application's log. */
    readonly log: (level: 'info' | 'warning', message: string, values: Record<string, unknown>) => void;
    readonly clock: Clock;
    /** The queue, which the broadcasts go through. */
    readonly jobs: () => JobDispatcher;
    /** The default database connection, whose transaction a faked broadcast waits for. Throws when there is none. */
    readonly database: () => DatabaseConnection;
    /** APP_ENV: in `local`, a refused subscription logs the patterns it was checked against. */
    readonly environment: string;
}
/** Thrown when a broadcast cannot be made, where it is dispatched. */
export declare class BroadcastError extends MimarError {
    constructor(message: string);
}
/** Thrown when a connection names a driver that does not exist. */
export declare class UnknownBroadcastConnectionError extends MimarError {
    constructor(name: string, known: readonly string[]);
}
/** What the broadcast job carries: one broadcast, ready to publish. */
export interface BroadcastJobPayload {
    readonly connection: string;
    readonly channels: readonly string[];
    readonly event: string;
    readonly data: Record<string, unknown>;
    readonly socket: string | null;
}
/** Publishes one broadcast through its connection. Registered on the queue by the application. */
export declare const broadcastJob: import("../queue/job.ts").JobDefinition<BroadcastJobPayload>;
/** What `broadcast.send()` may say besides the channels, the name and the data. */
export interface SendOptions {
    /** Leave out the browser tab that made the request (its `X-Socket-Id` header). */
    readonly toOthers?: boolean;
    /** The queue the broadcast goes on. */
    readonly queue?: string;
}
export declare class BroadcastManager extends EventBroadcaster {
    #private;
    static readonly builtInDrivers: readonly string[];
    /** The channel patterns of routes/channels.ts. */
    readonly channels: ChannelRegistry;
    readonly config: Frozen<BroadcastConfig>;
    constructor(options: BroadcastManagerOptions);
    /** Whether a connection of this name exists, with a driver that exists. */
    static knows(name: string, config: Frozen<BroadcastConfig>, drivers: ReadonlyMap<string, BroadcastDriverFactory>): boolean;
    /**
     * Whether broadcasts go through the queue: not when the default connection is the built-in `null` one, which drops
     * them. Only then is the broadcast job registered, so an application that does not broadcast has no job to run.
     */
    static queues(config: Frozen<BroadcastConfig>, drivers: ReadonlyMap<string, BroadcastDriverFactory>): boolean;
    /** What is wrong with the default connection's settings, for the startup checks. */
    static problems(config: Frozen<BroadcastConfig>, drivers: ReadonlyMap<string, BroadcastDriverFactory>): string[];
    /** The driver of a connection: BROADCAST_CONNECTION's when none is named. */
    connection(name?: string): BroadcastDriver;
    /** The current request's socket (`X-Socket-Id`), or null. */
    socket(): string | null;
    /** Records broadcasts instead of queueing them, for the rest of the test. */
    fake(): BroadcastFake;
    broadcast(event: {
        readonly name: string;
    }, options: AnyEventBroadcast, payload: unknown, socket: string | null, helper: string): Promise<void>;
    /** Broadcasts without an event's definition: `broadcast.send(channel('announcements'), 'Released', { version })`. */
    send(on: BroadcastChannel | readonly BroadcastChannel[], name: string, data?: object, options?: SendOptions, helper?: string): Promise<void>;
    /** Publishes a queued broadcast. A refusal that another attempt would get again fails the job for good. */
    publish(payload: BroadcastJobPayload, job?: JobContext): Promise<void>;
    /**
     * Answers `POST /broadcasting/auth`: the signed-in user may subscribe to the private or presence channel when the
     * pattern its name matches says so. 403 for a guest, a name that cannot be a channel's, a channel no pattern matches,
     * and a refusal.
     */
    authorize(request: HttpRequest<unknown>): Promise<HttpResponse<null>>;
}
