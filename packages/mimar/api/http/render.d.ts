import type { HttpRequest } from './request.ts';
import { HttpResponse } from './response.ts';
export interface RenderOptions {
    /** APP_DEBUG: show the real message and the stack of server errors. */
    debug: boolean;
    /** Always answer JSON (api routes). */
    json: boolean;
}
/** The status a thrown value renders as: its `status` when that is an error status, else 500. */
export declare function statusOf(error: unknown): number;
/** Renders an error by content negotiation: JSON for API clients, an HTML page for browsers, plain text otherwise. */
export declare function renderError(error: unknown, request: HttpRequest<unknown> | null, options: RenderOptions): Promise<HttpResponse>;
