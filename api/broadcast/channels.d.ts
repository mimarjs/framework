import type { AuthUser } from '../auth/index.ts';
import { MimarError } from '../errors/index.ts';
import type { PathParams } from '../routing/index.ts';
import type { JsonObject } from '../support/index.ts';
/** What a presence channel's callback lets in with: the member's details, which every subscriber sees. */
export type PresenceMember = JsonObject;
/** The callbacks `routes/channels.ts` registers: `export default (channel: Channels) => { channel.private(…) }`. */
export interface Channels {
    /**
     * Who may subscribe to the private channels a pattern matches: `channel.private('orders.{order}', async (user, {
     * order }) => (await Order.find(order))?.userId === user.id)`. A parameter matches up to the next dot.
     */
    private<const Pattern extends string>(pattern: Pattern, authorize: (user: AuthUser, params: Readonly<PathParams<Pattern>>) => boolean | Promise<boolean>): Channels;
    /**
     * Who may join the presence channels a pattern matches, and what the others see of them: the member's details, or
     * false to refuse. `channel.presence('rooms.{room}', (user) => ({ id: user.id, name: user.name }))`.
     */
    presence<const Pattern extends string>(pattern: Pattern, authorize: (user: AuthUser, params: Readonly<PathParams<Pattern>>) => PresenceMember | false | Promise<PresenceMember | false>): Channels;
}
/** A channel authorization file: `routes/channels.ts`. */
export type ChannelFile = (channels: Channels) => void;
/** Thrown when a channel pattern cannot work, where it is registered. */
export declare class InvalidChannelPatternError extends MimarError {
    constructor(message: string);
}
type Authorize = (user: AuthUser, params: Readonly<Record<string, string>>) => unknown;
/** The pattern a channel matched, its parameters and its callback. */
export interface ChannelMatch {
    readonly kind: 'private' | 'presence';
    readonly pattern: string;
    readonly params: Readonly<Record<string, string>>;
    readonly authorize: Authorize;
}
/** The application's channel patterns, in the order they were registered. */
export declare class ChannelRegistry implements Channels {
    #private;
    private<const Pattern extends string>(pattern: Pattern, authorize: (user: AuthUser, params: Readonly<PathParams<Pattern>>) => boolean | Promise<boolean>): Channels;
    presence<const Pattern extends string>(pattern: Pattern, authorize: (user: AuthUser, params: Readonly<PathParams<Pattern>>) => PresenceMember | false | Promise<PresenceMember | false>): Channels;
    /** The first pattern of the kind that matches the channel's name without its prefix, or null. */
    match(kind: 'private' | 'presence', name: string): ChannelMatch | null;
    /** The patterns, as `private orders.{order}`, for messages and `about`. */
    patterns(): readonly string[];
}
export {};
