import type { ServerResponse } from 'node:http';
import { HttpResponse } from './response.ts';
export declare function contentTypeOf(path: string): string;
/**
 * Checks cookies, serializes JSON bodies and checks files before anything is written, so a cookie a browser would
 * refuse, a serialization error (a Password in the data) or a missing file still becomes a proper error response.
 * `secure` is whether the request came over https: the default for each cookie's Secure flag.
 */
export declare function prepare(response: HttpResponse, secure: boolean): HttpResponse;
/** Writes a prepared response to a Node response. `head` sends headers only. */
export declare function writeToNode(response: HttpResponse, target: ServerResponse, head: boolean, signal: AbortSignal, secure?: boolean): Promise<void>;
/** Converts a prepared response to a web-standard Response (for `app.fetch` and in-process tests). */
export declare function toWebResponse(response: HttpResponse, head: boolean, signal: AbortSignal, secure?: boolean): Response;
