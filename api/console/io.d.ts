import { MimarError } from '../errors/index.ts';
export type Verbosity = 'quiet' | 'normal' | 'verbose';
export interface IoOptions {
    stdout: (text: string) => void;
    stderr: (text: string) => void;
    colors: boolean;
    /** Prompts can be shown: a terminal, and no --no-interaction. */
    interactive: boolean;
    verbosity: Verbosity;
    signal: AbortSignal;
    /** Answers by question text, for tests. */
    answers?: Readonly<Record<string, unknown>>;
    /** APP_ENV, for confirmInProduction. */
    environment: string;
    /** --force was given: confirmInProduction does not ask. */
    force: boolean;
}
export declare class PromptRequiredError extends MimarError {
    constructor(question: string, reason: string);
}
export interface Choice<V extends string> {
    readonly value: V;
    readonly label?: string;
    readonly hint?: string;
}
export declare class Io {
    #private;
    constructor(options: IoOptions);
    get interactive(): boolean;
    get verbosity(): Verbosity;
    /** Whether output is coloured: a terminal that shows colours, and no --no-color. */
    get colors(): boolean;
    /** Aborted on Ctrl+C. Pass it to long work so it stops cleanly. */
    get signal(): AbortSignal;
    /** Raw text, no newline added. */
    write(text: string): void;
    line(text?: string): void;
    newLine(count?: number): void;
    info(text: string): void;
    success(text: string): void;
    warn(text: string): void;
    error(text: string): void;
    /** Written only with --verbose. */
    debug(text: string): void;
    /** JSON for machines: always written, even with --quiet. */
    json(value: unknown): void;
    list(items: readonly string[]): void;
    /** An aligned table. */
    table(headers: readonly string[], rows: readonly (readonly unknown[])[]): void;
    ask(question: string, options?: {
        default?: string;
        placeholder?: string;
        validate?: (value: string) => string | undefined;
    }): Promise<string>;
    secret(question: string): Promise<string>;
    textarea(question: string, options?: {
        default?: string;
    }): Promise<string>;
    confirm(question: string, options?: {
        default?: boolean;
    }): Promise<boolean>;
    select<V extends string>(question: string, choices: readonly (V | Choice<V>)[], options?: {
        default?: V;
    }): Promise<V>;
    multiselect<V extends string>(question: string, choices: readonly (V | Choice<V>)[], options?: {
        default?: readonly V[];
    }): Promise<V[]>;
    /** Asks, filtering the choices `source` returns as the person types. */
    search<V extends string>(question: string, source: (term: string) => readonly V[] | Promise<readonly V[]>): Promise<V>;
    /** In production, asks before a destructive step; elsewhere, and with --force, goes ahead. */
    confirmInProduction(message: string): Promise<boolean>;
    /** Runs `work` for each item, showing progress in a terminal. */
    progress<T, R>(items: readonly T[], work: (item: T, index: number) => Promise<R>, options?: {
        label?: string;
    }): Promise<R[]>;
    /** Runs `work` behind a spinner in a terminal; prints the label once otherwise. */
    spinner<R>(label: string, work: () => Promise<R>): Promise<R>;
}
