import type { Clock } from '../support/index.ts';
import type { LogChannel } from './record.ts';
/** Writes each line synchronously to a file descriptor, so no line is lost if the process dies right after. */
export declare class StreamChannel implements LogChannel {
    #private;
    constructor(descriptor: 1 | 2);
    write(_record: unknown, formatted: string): void;
}
/** Drops everything. */
export declare class NullChannel implements LogChannel {
    write(): void;
}
/**
 * One file per day in `directory` (`mimar-2026-12-04.log`, dated in UTC by the application clock). Lines are buffered and
 * flushed every second, when the buffer passes 64 KB, on rotation and on shutdown. Files older than `days` are removed when
 * a new day starts.
 */
export declare class DailyChannel implements LogChannel {
    #private;
    constructor(directory: string, days: number, clock: Clock);
    write(_record: unknown, formatted: string): void;
    flush(): Promise<void>;
    close(): Promise<void>;
    /** The file the current day's lines go to. */
    path(date?: string): string;
}
