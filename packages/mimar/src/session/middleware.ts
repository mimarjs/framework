// startSession(): loads the session before the handler and saves it after, applying what the response asked to flash.
import { currentApplication } from '../scope/index.ts'
import { defineMiddleware, HttpRequest, type HttpResponse, type Middleware, type SessionIntent, sessionBridgeSlot } from '../http/index.ts'
import { isJsonValue, type JsonValue } from '../support/index.ts'
import { SessionManager } from './manager.ts'
import { Session, sessionSlot } from './session.ts'

/** Field names never flashed back to a form: anything with "password" in it, and the framework's own fields. */
const neverFlashed = /password|^_token$|^_method$/i

function flashable(value: unknown, except: ReadonlySet<string>, depth = 0): JsonValue | undefined {
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
        const result: Record<string, JsonValue> = {}
        for (const [key, item] of Object.entries(value)) {
            if (neverFlashed.test(key) || (depth === 0 && except.has(key))) continue
            const kept = flashable(item, except, depth + 1)
            if (kept !== undefined) result[key] = kept
        }
        return result
    }
    if (Array.isArray(value))
        return value.map((item) => flashable(item, except, depth + 1)).filter((item) => item !== undefined) as JsonValue[]
    // Uploaded files and anything else that is not JSON stay behind.
    return isJsonValue(value) ? value : undefined
}

async function apply(
    session: Session,
    request: HttpRequest<unknown>,
    intents: readonly SessionIntent[],
    dontFlash: readonly string[],
): Promise<void> {
    for (const intent of intents) {
        if (intent.kind === 'flash') session.flash(intent.key, intent.value)
        else if (intent.kind === 'errors') {
            const bags = session.get<Record<string, Record<string, string[]>>>('_errors', {})
            const errors = {
                ...bags[intent.bag],
                ...Object.fromEntries(Object.entries(intent.errors).map(([field, list]) => [field, [...list]])),
            }
            session.flash('_errors', { ...bags, [intent.bag]: errors })
        } else {
            let data: unknown
            try {
                data = (await HttpRequest.parsedBody(request)).data
            } catch {
                continue
            }
            const input = flashable(data, new Set([...intent.except, ...dontFlash]))
            if (input !== undefined) session.flash('_old_input', input)
        }
    }
}

/** Whether this request is a page view worth returning to with `back()`. */
function isPageView(request: HttpRequest<unknown>): boolean {
    if (request.method !== 'GET' || request.route === null || request.expectsJson()) return false
    if (request.header('x-requested-with')?.toLowerCase() === 'xmlhttprequest') return false
    if (request.header('precognition') !== null) return false
    const purpose = request.header('sec-purpose') ?? request.header('purpose') ?? ''
    return !purpose.includes('prefetch')
}

/**
 * Loads the request's session, makes it available to `session`, `flash`, `old()` and `back()`, and saves it before the
 * response is written. In the `web` group by default.
 */
export const startSession = defineMiddleware(
    (): Middleware =>
        async (request, next): Promise<HttpResponse> => {
            const manager = currentApplication('startSession()').resolve(SessionManager)
            const session = await manager.load(request)
            const response = await sessionBridgeSlot.with(session, () => sessionSlot.with(session, () => next(request)))
            await apply(session, request, response.session, manager.dontFlash())
            if (isPageView(request) && response.statusCode < 300) Session.rememberUrl(session, `${request.path}${request.url.search}`)
            return manager.save(session, response)
        },
    'startSession',
)
