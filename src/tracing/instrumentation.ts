// What the tracer makes of each framework tracing channel: the span's name and kind, where its parent comes from, its
// attributes (OpenTelemetry's semantic conventions where they have one, `mimar.*` where not), and when it failed.
//
// Spans leave the application for a tracing service, so they hold no user data: no bound query values, no email
// addresses, subjects or bodies, no query-string values, no request or response bodies. A failure of the framework's
// own work is described without its message, which can quote data (`database error 23505`, `HTTP 404`); a failure in
// the application's own code (a job, a command, a workflow step, a span of its own) keeps its message.
import { formatTraceparent, parseTraceparent, type RemoteContext } from './context.ts'
import type { AttributeValue, Span, SpanKind } from './span.ts'

/** Where a span's parent comes from. */
export type ParentRule =
    /** The current span; without one, the call is not traced (a query outside any request, job or command). */
    | 'current'
    /** The current span, or a new trace without one. */
    | 'current-or-root'
    /** The trace the event carries from another process (a request's header), else the current span, else a new trace. */
    | 'remote-or-current'
    /** The trace the event carries from another process (a job's envelope), else a new trace: never the current span. */
    | 'remote-or-root'

export interface Instrumentation {
    readonly channel: string
    readonly kind: SpanKind
    readonly parent: ParentRule
    /** The trace the event carries from another process, for the remote rules. */
    remote?(event: any): RemoteContext | null
    /** The span's name and first attributes, from the start event. */
    start(event: any): { readonly name: string; readonly attributes: Readonly<Record<string, AttributeValue | null | undefined>> }
    /** Called when the call settled: sets what is known then (a status code, a row count) and fails the span if needed. */
    end?(event: any, span: Span): void
    /** Called when the call threw: fails the span. Without it, the error's name and `<what> failed` describe it. */
    error?(event: any, error: unknown, span: Span): void
    /** Passes the trace on with the call, before it is made: the `traceparent` header of an outgoing request. */
    inject?(event: any, span: Span): void
}

/** The kind of a failure, for `error.type`: an error's code when it is text, else its name. */
export function errorType(error: unknown): string {
    if (typeof error === 'object' && error !== null) {
        const code = (error as { code?: unknown }).code
        if (typeof code === 'string' && code !== '') return code
        const name = (error as { name?: unknown }).name
        if (typeof name === 'string' && name !== '' && name !== 'Error') return name
    }
    return '_OTHER'
}

/** An error's own message: for failures in the application's code, whose messages it wrote. */
export function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error)
}

const standardMethods: readonly string[] = ['GET', 'HEAD', 'POST', 'PUT', 'DELETE', 'CONNECT', 'OPTIONS', 'TRACE', 'PATCH', 'QUERY']

/** A request method as OpenTelemetry records it: a standard one as it is, any other as `_OTHER` (and `HTTP` in names). */
function method(value: string): { readonly name: string; readonly attribute: string; readonly original: string | null } {
    const upper = value.toUpperCase()
    return standardMethods.includes(upper)
        ? { name: upper, attribute: upper, original: null }
        : { name: 'HTTP', attribute: '_OTHER', original: value }
}

/** A URL without its user name and password, its query values replaced by `REDACTED`, and without its fragment. */
export function redactedUrl(text: string): string {
    let url: URL
    try {
        url = new URL(text)
    } catch {
        return text.replace(/[?#].*$/, '')
    }
    url.username = ''
    url.password = ''
    url.hash = ''
    const names = [...url.searchParams.keys()]
    url.search = ''
    const query = names.map((name) => `${encodeURIComponent(name)}=REDACTED`).join('&')
    return query === '' ? url.toString() : `${url.toString()}?${query}`
}

/** SQL with every literal replaced by `?`: quoted strings and numbers. Placeholders (`?`, `$1`) stay as written. */
export function sanitizedSql(sql: string): string {
    return sql.replace(/[eEnNxXbB]?'(?:[^']|'')*'/g, '?').replace(/(?<![\w$.?])-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?(?![\w.])/g, '?')
}

/** The table a statement works on, when it names one after FROM, INTO, UPDATE, JOIN or TABLE. */
export function tableOf(sql: string): string | null {
    const match = /\b(?:from|into|update|join|table)\s+("[^"]+"|`[^`]+`|\[[^\]]+\]|[A-Za-z_][\w$]*(?:\.[A-Za-z_][\w$]*)?)/i.exec(sql)
    if (match === null) return null
    return match[1]!.replace(/["`[\]]/g, '')
}

const databaseSystems: Readonly<Record<string, string>> = {
    sqlite: 'sqlite',
    pgsql: 'postgresql',
    postgres: 'postgresql',
    postgresql: 'postgresql',
    mysql: 'mysql',
    mariadb: 'mariadb',
}

function header(request: { header?(name: string): string | null }, name: string): string | null {
    return typeof request.header === 'function' ? request.header(name) : null
}

function failed(what: string) {
    return (_event: unknown, error: unknown, span: Span) => span.fail(`${what} failed`, errorType(error))
}

function ownFailure(_event: unknown, error: unknown, span: Span): void {
    span.fail(errorMessage(error), errorType(error))
}

/** The channels the tracer follows, and the spans it makes of them. */
export const instrumentations: readonly Instrumentation[] = [
    {
        channel: 'mimar:http.request',
        kind: 'server',
        parent: 'remote-or-current',
        remote: (event: { request: { header?(name: string): string | null } }) =>
            parseTraceparent(header(event.request, 'traceparent'), header(event.request, 'tracestate')),
        start(event: { request: { method: string; path: string; url: URL } }) {
            const { name, attribute, original } = method(event.request.method)
            return {
                name,
                attributes: {
                    'http.request.method': attribute,
                    'http.request.method_original': original,
                    'url.path': event.request.path,
                    'url.scheme': event.request.url.protocol.replace(/:$/, ''),
                    'server.address': event.request.url.hostname,
                },
            }
        },
        end(event: { request: { method: string; route?: { path: string } | null }; result?: { statusCode?: number } }, span) {
            const route = event.request.route?.path ?? null
            if (route !== null) span.rename(`${method(event.request.method).name} ${route}`).setAttribute('http.route', route)
            const status = event.result?.statusCode
            if (typeof status === 'number') {
                span.setAttribute('http.response.status_code', status)
                if (status >= 500) span.fail(`HTTP ${status}`, String(status))
            }
        },
        error: failed('the request'),
    },
    {
        channel: 'mimar:db.query',
        kind: 'client',
        parent: 'current',
        start(event: { connection: string; driver?: string; operation: string; sql: string }) {
            const operation = event.operation.toUpperCase()
            const table = operation === 'BEGIN' || operation === 'COMMIT' || operation === 'ROLLBACK' ? null : tableOf(event.sql)
            return {
                name: table === null ? operation : `${operation} ${table}`,
                attributes: {
                    'db.system.name': event.driver === undefined ? null : (databaseSystems[event.driver] ?? event.driver),
                    'db.operation.name': operation,
                    'db.collection.name': table,
                    'db.query.text': sanitizedSql(event.sql),
                    'mimar.db.connection': event.connection,
                },
            }
        },
        end(event: { rows: number; operation: string }, span) {
            if (event.operation === 'select') span.setAttribute('db.response.returned_rows', event.rows)
        },
        error(_event, error, span) {
            const code = (error as { databaseCode?: unknown } | null)?.databaseCode
            if (typeof code === 'string' && code !== '') span.fail(`database error ${code}`, code)
            else span.fail('database error', errorType(error))
        },
    },
    {
        channel: 'mimar:cache.operation',
        kind: 'client',
        parent: 'current',
        start: (event: { store: string; operation: string; key: string | null }) => ({
            name: `cache.${event.operation}`,
            attributes: { 'mimar.cache.store': event.store, 'mimar.cache.operation': event.operation, 'mimar.cache.key': event.key },
        }),
        end(event: { hit?: boolean }, span) {
            if (event.hit !== undefined) span.setAttribute('mimar.cache.hit', event.hit)
        },
        error: failed('the cache operation'),
    },
    {
        channel: 'mimar:queue.job',
        kind: 'consumer',
        parent: 'remote-or-root',
        remote: (event: { traceparent?: string | null }) => parseTraceparent(event.traceparent ?? null),
        start: (event: { connection: string; queue: string; name: string; id: string; attempt: number }) => ({
            name: event.name,
            attributes: {
                'messaging.system': 'mimar',
                'messaging.operation.type': 'process',
                'messaging.destination.name': event.queue,
                'messaging.message.id': event.id,
                'mimar.queue.connection': event.connection,
                'mimar.job.attempt': event.attempt,
            },
        }),
        end(event: { outcome?: string; failure?: unknown }, span) {
            if (event.outcome !== undefined) span.setAttribute('mimar.job.outcome', event.outcome)
            if (event.outcome === 'failed' || event.outcome === 'fail' || event.outcome === 'timed-out' || event.outcome === 'hung') {
                if (event.failure === undefined) span.fail(`the attempt ${event.outcome === 'fail' ? 'failed' : event.outcome}`, '_OTHER')
                else ownFailure(event, event.failure, span)
            }
        },
        error: ownFailure,
    },
    {
        channel: 'mimar:httpClient.request',
        kind: 'client',
        parent: 'current',
        start(event: { method: string; url: string; attempt: number }) {
            const { name, attribute, original } = method(event.method)
            let host: string | null = null
            let port: number | null = null
            try {
                const url = new URL(event.url)
                host = url.hostname
                port = url.port === '' ? (url.protocol === 'https:' ? 443 : url.protocol === 'http:' ? 80 : null) : Number(url.port)
            } catch {}
            return {
                name,
                attributes: {
                    'http.request.method': attribute,
                    'http.request.method_original': original,
                    'url.full': redactedUrl(event.url),
                    'server.address': host,
                    'server.port': port,
                    'http.request.resend_count': event.attempt > 1 ? event.attempt - 1 : null,
                },
            }
        },
        inject(event: { headers: Headers }, span) {
            event.headers.set('traceparent', formatTraceparent(span))
            if (span.traceState === null) event.headers.delete('tracestate')
            else event.headers.set('tracestate', span.traceState)
        },
        end(event: { status: number | null }, span) {
            if (event.status === null) return
            span.setAttribute('http.response.status_code', event.status)
            if (event.status >= 400) span.fail(`HTTP ${event.status}`, String(event.status))
        },
        error(_event, error, span) {
            const type = errorType(error)
            span.fail(type === '_OTHER' ? 'the request failed' : `the request failed: ${type}`, type)
        },
    },
    {
        channel: 'mimar:console.command',
        kind: 'internal',
        parent: 'current-or-root',
        start: (event: { name: string }) => ({ name: event.name, attributes: { 'mimar.command.name': event.name } }),
        end(event: { result?: unknown }, span) {
            const code = typeof event.result === 'number' ? event.result : 0
            span.setAttribute('process.exit.code', code)
            if (code !== 0) span.fail(`exit code ${code}`, String(code))
        },
        error(_event, error, span) {
            span.setAttribute('process.exit.code', 1)
            ownFailure(_event, error, span)
        },
    },
    {
        channel: 'mimar:schedule.task',
        kind: 'internal',
        parent: 'current-or-root',
        start: (event: { task: string }) => ({ name: event.task, attributes: { 'mimar.schedule.task': event.task } }),
        end(event: { outcome?: string; failure?: unknown }, span) {
            if (event.outcome !== undefined) span.setAttribute('mimar.schedule.outcome', event.outcome)
            if (event.outcome === 'failed') {
                if (event.failure === undefined) span.fail('the task failed', '_OTHER')
                else ownFailure(event, event.failure, span)
            }
        },
        error: ownFailure,
    },
    {
        channel: 'mimar:mail.send',
        kind: 'client',
        parent: 'current',
        start: (event: { mailer: string; message: { mailable: string | null } }) => ({
            name: 'mail.send',
            attributes: { 'mimar.mail.mailer': event.mailer, 'mimar.mail.mailable': event.message.mailable },
        }),
        error: failed('the mail'),
    },
    {
        channel: 'mimar:notification.send',
        kind: 'internal',
        parent: 'current',
        start: (event: { notification: string | null; channel: string }) => ({
            name: 'notification.send',
            attributes: { 'mimar.notification.name': event.notification, 'mimar.notification.channel': event.channel },
        }),
        error: failed('the notification'),
    },
    {
        channel: 'mimar:view.render',
        kind: 'internal',
        parent: 'current',
        start: (event: { name: string; renderer: string; via: string }) => ({
            name: 'view.render',
            attributes: { 'mimar.view.name': event.name, 'mimar.view.renderer': event.renderer, 'mimar.view.via': event.via },
        }),
        error: failed('the render'),
    },
    {
        channel: 'mimar:storage.operation',
        kind: 'client',
        parent: 'current',
        start: (event: { disk: string; operation: string; path: string }) => ({
            name: `storage.${event.operation}`,
            attributes: { 'mimar.storage.disk': event.disk, 'mimar.storage.operation': event.operation, 'mimar.storage.path': event.path },
        }),
        error: failed('the storage operation'),
    },
    {
        channel: 'mimar:broadcast.publish',
        kind: 'producer',
        parent: 'current',
        start: (event: { connection: string; event: string; channels: readonly string[] }) => ({
            name: 'broadcast.publish',
            attributes: {
                'mimar.broadcast.connection': event.connection,
                'mimar.broadcast.event': event.event,
                'mimar.broadcast.channels': [...event.channels],
            },
        }),
        error: failed('the broadcast'),
    },
    {
        channel: 'mimar:workflow.advance',
        kind: 'internal',
        parent: 'current-or-root',
        start: (event: { workflow: string; run: string }) => ({
            name: `workflow ${event.workflow}`,
            attributes: { 'mimar.workflow.name': event.workflow, 'mimar.workflow.run': event.run },
        }),
        end(event: { outcome?: string }, span) {
            if (event.outcome !== undefined) span.setAttribute('mimar.workflow.outcome', event.outcome)
            if (event.outcome === 'failed') span.fail('the run failed', '_OTHER')
        },
        error: ownFailure,
    },
    {
        channel: 'mimar:workflow.step',
        kind: 'internal',
        parent: 'current',
        start: (event: { workflow: string; run: string; step: string; attempt: number }) => ({
            name: `step ${event.step}`,
            attributes: {
                'mimar.workflow.name': event.workflow,
                'mimar.workflow.run': event.run,
                'mimar.workflow.step': event.step,
                'mimar.workflow.attempt': event.attempt,
            },
        }),
        end(event: { outcome?: string }, span) {
            if (event.outcome !== undefined) span.setAttribute('mimar.workflow.outcome', event.outcome)
            if (event.outcome === 'failed' || event.outcome === 'retrying') span.fail('the attempt failed', '_OTHER')
        },
        error: ownFailure,
    },
    {
        channel: 'mimar:tracing.span',
        kind: 'internal',
        parent: 'current-or-root',
        start: (event: { name: string; attributes?: Readonly<Record<string, AttributeValue | null | undefined>> }) => ({
            name: event.name,
            attributes: event.attributes ?? {},
        }),
        error: ownFailure,
    },
]
