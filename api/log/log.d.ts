import type { LogConfig, LogLevel } from '../config/index.ts';
import { type Clock, type Frozen } from '../support/index.ts';
import { type LogChannel, type LogRecord, serializeError } from './record.ts';
/**
 * Fields a kernel attaches to every line written in its scope: `{ request: { id, method, path } }`,
 * `{ job: { name, id, attempt } }`, `{ command: { name } }`.
 */
export declare const logFields: import("../scope/scope.ts").ScopeSlot<Readonly<Record<string, unknown>>>;
export interface Logger {
    debug(message: string, context?: Record<string, unknown>): void;
    info(message: string, context?: Record<string, unknown>): void;
    notice(message: string, context?: Record<string, unknown>): void;
    warning(message: string, context?: Record<string, unknown>): void;
    error(message: string, context?: Record<string, unknown>): void;
    critical(message: string, context?: Record<string, unknown>): void;
}
export type LogChannelFactory = (options: {
    name: string;
    basePath: string;
    clock: Clock;
}) => LogChannel;
export interface LogManagerOptions {
    config: LogConfig | Frozen<LogConfig>;
    basePath: string;
    clock: Clock;
    /** Channels registered by name in providers (`app.log().extend(name, factory)`). */
    custom?: ReadonlyMap<string, LogChannelFactory>;
    /** Colour the text format. Defaults to whether standard error is a terminal. */
    colors?: boolean;
}
/** One per application. Built at boot from the `log` section; channels open on first use. */
export declare class LogManager {
    #private;
    constructor(options: LogManagerOptions);
    /** The channel names this manager can write to: built-in and registered. */
    knownChannels(): string[];
    /** Problems with the configured channels, for the startup checks. */
    problems(): string[];
    write(level: LogLevel, message: string, values?: Record<string, unknown>, channels?: readonly string[]): void;
    /** A logger that writes only to `name`. */
    channel(name: string): Logger;
    /** Captures records instead of writing them, for this application only. */
    fake(): LogFake;
    flush(): Promise<void>;
    close(): Promise<void>;
}
type RecordMatch = string | RegExp | ((record: LogRecord) => boolean);
/** What `log.fake()` returns: the captured records and assertions about them. */
export declare class LogFake {
    readonly records: LogRecord[];
    assertLogged(level: LogLevel, match: RecordMatch): void;
    assertNotLogged(level: LogLevel, match: RecordMatch): void;
    assertNothingLogged(): void;
}
/** The logger of the current application: `log.info('Order placed', { orderId })`. */
export declare const log: Readonly<{
    debug: (message: string, values?: Record<string, unknown>) => void;
    info: (message: string, values?: Record<string, unknown>) => void;
    notice: (message: string, values?: Record<string, unknown>) => void;
    warning: (message: string, values?: Record<string, unknown>) => void;
    error: (message: string, values?: Record<string, unknown>) => void;
    critical: (message: string, values?: Record<string, unknown>) => void;
    /** Writes only to the named channel: `log.channel('audit').info(…)`. */
    channel: (name: string) => Logger;
    /** In tests: capture records instead of writing them. */
    fake: () => LogFake;
}>;
export { serializeError };
