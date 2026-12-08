// Turns a thrown value into a response. The kernel asks the application's renderers first (`exceptions.render`); this
// is what happens when none of them answers.
import { STATUS_CODES } from 'node:http'
import { HttpError, MimarError } from '../errors/index.ts'
import { escapeHtml } from '../str/index.ts'
import type { HttpRequest } from './request.ts'
import { HttpResponse, html, json, text } from './response.ts'

export interface RenderOptions {
    /** APP_DEBUG: show the real message and the stack of server errors. */
    debug: boolean
    /** Always answer JSON (api routes). */
    json: boolean
    /** The HTML page for an error status (the application's error pages, the debug page); null for the built-in page. */
    page?: (status: number, message: string) => Promise<HttpResponse | null>
}

/**
 * The status an error declares for the visitor, or null. Only the framework's errors declare one (`HttpError`, and any
 * `MimarError` made with a `status`: validation, CSRF, throttling…), and errors that render themselves. Another
 * library's error with a `status` (an HTTP client's 403 from another service) was not written for the visitor.
 */
export function declaredStatus(error: unknown): number | null {
    if (error === null || typeof error !== 'object') return null
    const status = (error as { status?: unknown }).status
    if (typeof status !== 'number') return null
    return error instanceof MimarError || typeof (error as { render?: unknown }).render === 'function' ? status : null
}

/** The status a thrown value renders as: the error status it declares (see `declaredStatus`), else 500. */
export function statusOf(error: unknown): number {
    const status = declaredStatus(error)
    return status !== null && Number.isInteger(status) && status >= 400 && status <= 599 ? status : 500
}

/** Status texts Node does not know. */
const statusTexts: Readonly<Record<number, string>> = Object.freeze({ 419: 'Page Expired' })

/** The text for a status: Not Found, Page Expired… */
export const statusText = (status: number): string => statusTexts[status] ?? STATUS_CODES[status] ?? 'Error'

function messageOf(error: unknown, status: number, debug: boolean): string {
    if (status >= 500 && !debug) return 'Server Error'
    if (error instanceof Error && error.message) return error.message
    return statusText(status)
}

/** The response the error renders itself as, through its own `render(request)` method; null when it has none. */
export async function renderOwn(error: unknown, request: HttpRequest<unknown>): Promise<HttpResponse | null> {
    const custom = (error as { render?: unknown } | null)?.render
    if (typeof custom !== 'function') return null
    const rendered: unknown = await custom.call(error, request)
    return rendered instanceof HttpResponse ? rendered : null
}

/** Renders an error by content negotiation: JSON for API clients, an HTML page for browsers, plain text otherwise. */
export async function renderError(error: unknown, request: HttpRequest<unknown> | null, options: RenderOptions): Promise<HttpResponse> {
    const status = statusOf(error)
    const message = messageOf(error, status, options.debug)
    const extra = error instanceof HttpError ? error.headers : {}
    const stack = options.debug && status >= 500 && error instanceof Error ? (error.stack ?? '') : ''

    let response: HttpResponse
    if (options.json || request === null || request.expectsJson()) {
        const body: Record<string, unknown> = { message }
        if (stack) {
            body.exception = (error as Error).name
            if ((error as { code?: unknown }).code !== undefined) body.code = (error as { code: unknown }).code
            body.trace = stack
                .split('\n')
                .slice(1)
                .map((line) => line.trim())
        }
        response = json(body, status)
    } else if (request.accepts('text/html', 'text/plain') === 'text/html') {
        const page = (await options.page?.(status, message)) ?? null
        if (page !== null) return page.status(status).withHeaders(extra)
        const title = `${status} ${statusText(status)}`
        response = html(
            `<!doctype html>\n<html lang="en">\n<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(title)}</title>` +
                '<style>body{font-family:system-ui,sans-serif;margin:4rem auto;max-width:48rem;padding:0 1rem;color:#222}h1{font-size:1.5rem}pre{background:#f5f5f5;padding:1rem;overflow:auto;font-size:.85rem}</style></head>\n' +
                `<body><h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p>${stack ? `<pre>${escapeHtml(stack)}</pre>` : ''}</body>\n</html>\n`,
            status,
        )
    } else {
        response = text(`${status} ${message}\n`, status)
    }
    return response.withHeaders(extra)
}
