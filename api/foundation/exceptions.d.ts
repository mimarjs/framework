import type { HttpRequest, HttpResponse } from '../http/index.ts';
type ErrorClass<E extends Error = Error> = abstract new (...args: never[]) => E;
export type ReportHook = (error: unknown, information: Readonly<Record<string, unknown>>) => void | Promise<void>;
export declare class Exceptions {
    #private;
    /** Calls `hook` for every reported error (send it to Sentry, page someone). */
    report(hook: ReportHook): void;
    /** Errors of these classes are never reported. */
    dontReport(...types: ErrorClass[]): void;
    /**
     * Renders errors of `type` yourself. The first matching renderer wins; a second one for the same class replaces the
     * first, so the application's renderer replaces a package's.
     */
    render<E extends Error>(type: ErrorClass<E>, render: (error: E, request: HttpRequest<unknown>) => HttpResponse | Promise<HttpResponse>): void;
    /** Fields never flashed back to a form after a validation error (password fields are already on the list). */
    dontFlash(...fields: string[]): void;
    shouldReport(error: unknown): boolean;
    get reporters(): readonly ReportHook[];
    get flashExceptions(): readonly string[];
    renderFor(error: unknown, request: HttpRequest<unknown>): Promise<HttpResponse | null>;
}
export {};
