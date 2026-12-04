import diagnostics from 'node:diagnostics_channel';
import { type ScopeApplication } from '../scope/index.ts';
import type { AnyCommand } from './command.ts';
/** Publishes start, end and error events for every command: `mimar:console.command`. */
export declare const consoleCommandChannel: diagnostics.TracingChannel<{
    name: string;
    argv: readonly string[];
}, {
    name: string;
    argv: readonly string[];
}>;
export interface RunOptions {
    stdout?: (text: string) => void;
    stderr?: (text: string) => void;
    /** Answers by question text (tests). With answers, prompts never wait for a person. */
    answers?: Readonly<Record<string, unknown>>;
    /** Whether prompts may be shown. Default: standard input and output are terminals. */
    interactive?: boolean;
    colors?: boolean;
    /** APP_ENV, for confirmInProduction. */
    environment?: string;
    signal?: AbortSignal;
}
export declare class ConsoleKernel {
    #private;
    constructor(app: ScopeApplication, commands?: Iterable<AnyCommand>, version?: string);
    /** Registers a command. A command with the same name is replaced (so an application can override a framework command). */
    register(command: AnyCommand): void;
    get(name: string): AnyCommand | undefined;
    all(): AnyCommand[];
    /** Runs a command line and returns the exit code. */
    run(argv: readonly string[], options?: RunOptions): Promise<number>;
    /** The help text of a command. */
    help(command: AnyCommand): string;
    /** The `list` output: every visible command, grouped by the part before the colon. */
    listing(): string;
}
