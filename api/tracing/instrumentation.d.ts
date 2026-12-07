import { type RemoteContext } from './context.ts';
import type { AttributeValue, Span, SpanKind } from './span.ts';
/** Where a span's parent comes from. */
export type ParentRule = 
/** The current span; without one, the call is not traced (a query outside any request, job or command). */
'current'
/** The current span, or a new trace without one. */
 | 'current-or-root'
/** The trace the event carries from another process (a request's header), else the current span, else a new trace. */
 | 'remote-or-current'
/** The trace the event carries from another process (a job's envelope), else a new trace: never the current span. */
 | 'remote-or-root';
export interface Instrumentation {
    readonly channel: string;
    readonly kind: SpanKind;
    readonly parent: ParentRule;
    /** The trace the event carries from another process, for the remote rules. */
    remote?(event: any): RemoteContext | null;
    /** The span's name and first attributes, from the start event. */
    start(event: any): {
        readonly name: string;
        readonly attributes: Readonly<Record<string, AttributeValue | null | undefined>>;
    };
    /** Called when the call settled: sets what is known then (a status code, a row count) and fails the span if needed. */
    end?(event: any, span: Span): void;
    /** Called when the call threw: fails the span. Without it, the error's name and `<what> failed` describe it. */
    error?(event: any, error: unknown, span: Span): void;
    /** Passes the trace on with the call, before it is made: the `traceparent` header of an outgoing request. */
    inject?(event: any, span: Span): void;
}
/** The kind of a failure, for `error.type`: an error's code when it is text, else its name. */
export declare function errorType(error: unknown): string;
/** An error's own message: for failures in the application's code, whose messages it wrote. */
export declare function errorMessage(error: unknown): string;
/** A URL without its user name and password, its query values replaced by `REDACTED`, and without its fragment. */
export declare function redactedUrl(text: string): string;
/** SQL with every literal replaced by `?`: quoted strings and numbers. Placeholders (`?`, `$1`) stay as written. */
export declare function sanitizedSql(sql: string): string;
/** The table a statement works on, when it names one after FROM, INTO, UPDATE, JOIN or TABLE. */
export declare function tableOf(sql: string): string | null;
/** The channels the tracer follows, and the spans it makes of them. */
export declare const instrumentations: readonly Instrumentation[];
