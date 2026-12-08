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
/**
 * The status an error declares for the visitor, or null. Only the framework's errors declare one (`HttpError`, and any
 * `MimarError` made with a `status`: validation, CSRF, throttling…), and errors that render themselves. Another
 * library's error with a `status` (an HTTP client's 403 from another service) was not written for the visitor.
 */
export declare function declaredStatus(error: unknown): number | null;
/** The status a thrown value renders as: the error status it declares (see `declaredStatus`), else 500. */
export declare function statusOf(error: unknown): number;
/** The text for a status: Not Found, Page Expired… */
export declare const statusText: (status: number) => string;
/** The response the error renders itself as, through its own `render(request)` method; null when it has none. */
export declare function renderOwn(error: unknown, request: HttpRequest<unknown>): Promise<HttpResponse | null>;
/** Renders an error by content negotiation: JSON for API clients, an HTML page for browsers, plain text otherwise. */
export declare function renderError(error: unknown, request: HttpRequest<unknown> | null, options: RenderOptions): Promise<HttpResponse>;
