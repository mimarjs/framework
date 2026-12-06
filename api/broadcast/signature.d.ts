/** HMAC-SHA256 of `text` with `secret`, in hex. */
export declare function pusherHmac(secret: string, text: string): string;
/** What the auth endpoint answers a subscription with, and what the WebSocket server checks. */
export interface ChannelAuth {
    /** `key:HMAC-SHA256(socket_id:channel[:channel_data], secret)`. */
    readonly auth: string;
    /** A presence channel's member: `{"user_id":1,"user_info":{…}}`, exactly as signed. */
    readonly channel_data?: string;
}
/** Signs a subscription to a private or presence channel. */
export declare function signChannel(key: string, secret: string, socketId: string, channel: string, channelData?: string): ChannelAuth;
/** What a signed HTTP API request is made of. */
export interface SignRequest {
    readonly method: string;
    /** The path, from `/apps/`: `/apps/3/events`. */
    readonly path: string;
    readonly key: string;
    readonly secret: string;
    /** The body as sent, or null for a request without one. */
    readonly body: string | null;
    /** Seconds since the epoch. */
    readonly timestamp: number;
    /** The request's own parameters, such as `info` or `filter_by_prefix`. */
    readonly params?: Readonly<Record<string, string>>;
}
/**
 * The query string of a signed HTTP API request: the parameters with `auth_key`, `auth_timestamp`, `auth_version` and
 * (with a body) `body_md5`, sorted by name and not escaped, then `auth_signature`, the HMAC of the method, the path and
 * that string, one per line.
 */
export declare function signedQuery(request: SignRequest): string;
