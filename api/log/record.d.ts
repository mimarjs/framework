import type { LogLevel } from '../config/index.ts';
export interface LogRecord {
    readonly time: Temporal.Instant;
    readonly level: LogLevel;
    readonly message: string;
    /** The record's own context, already redacted. */
    readonly context: Readonly<Record<string, unknown>>;
    /** Fields from the scope: the request, job or command, the context values, the trace id. */
    readonly scope: Readonly<Record<string, unknown>>;
    readonly channel: string;
}
/** A destination for records. Custom channels implement this and are registered by name in a provider. */
export interface LogChannel {
    write(record: LogRecord, formatted: string): void;
    flush?(): Promise<void>;
    close?(): Promise<void>;
}
/** Turns errors into plain data, with their code, status, context and cause chain. */
export declare function serializeError(error: unknown, depth?: number): unknown;
/** Replaces the values of keys named like secrets with `[redacted]`, at any depth. */
export declare function redact(value: unknown, names: ReadonlySet<string>, depth?: number): unknown;
/** One JSON object per line: the format for machines and production. */
export declare function formatJson(record: LogRecord): string;
/** Aligned lines for people. Colour only when `colors` is true (a terminal that wants it). */
export declare function formatText(record: LogRecord, colors: boolean): string;
