import { type Attempt, type Limit } from '../cache/index.ts';
import { HttpError } from '../errors/index.ts';
import type { HttpRequest } from './request.ts';
/** Too many attempts. 429, with Retry-After. */
export declare class ThrottleError extends HttpError {
    readonly retryAfter: number;
    constructor(attempt: Pick<Attempt, 'limit' | 'retryAfter'>);
}
/** Rate limits by key, for limits that are not per route: `await rateLimit.attempt(`login:${email}`, { perMinute: 5 })`. */
export declare const rateLimit: Readonly<{
    /** Takes an attempt; throws ThrottleError (429) when none is left. */
    attempt(key: string, limit: Limit): Promise<Attempt>;
    /** Takes an attempt and says whether it was allowed, without throwing. */
    hit: (key: string, limit: Limit) => Promise<Attempt>;
    remaining: (key: string, limit: Limit) => Promise<number>;
    clear: (key: string) => Promise<void>;
}>;
export type ThrottleOptions = Limit & {
    /** Whose attempts are counted: by IP, by signed-in user, or a key of your own. Default: the user when signed in, else the IP. */
    by?: 'ip' | 'user' | ((request: HttpRequest<unknown>) => string | null);
    /** Names the limit, so several routes can share it. Default: the route. */
    name?: string;
};
/** Limits how often a route is called. Responses carry X-RateLimit-Limit and X-RateLimit-Remaining; a 429 carries Retry-After. */
export declare const throttle: import("./middleware.ts").MiddlewareFactory<[options: ThrottleOptions]>;
