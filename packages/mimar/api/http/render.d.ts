import type { HttpRequest } from './request.ts';
import { HttpResponse } from './response.ts';
export interface RenderOptions {
    /** APP_DEBUG: show the real message and the stack of server errors. */
    debug: boolean;
    /** Always answer JSON (api routes). */
    json: boolean;
    /** The HTML page for an error status (the application's error pages, the debug page); null for the built-in page. */
    page?: (status: number, message: string) => Promise<HttpResponse | null>;
}
/** The status a thrown value renders as: its `status` when that is an error status, else 500. */
export declare function statusOf(error: unknown): number;
/** The text for a status: Not Found, Page Expired… */
export declare const statusText: (status: number) => string;
/** The response the error renders itself as, through its own `render(request)` method; null when it has none. */
export declare function renderOwn(error: unknown, request: HttpRequest<unknown>): Promise<HttpResponse | null>;
/** Renders an error by content negotiation: JSON for API clients, an HTML page for browsers, plain text otherwise. */
export declare function renderError(error: unknown, request: HttpRequest<unknown> | null, options: RenderOptions): Promise<HttpResponse>;
