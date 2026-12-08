import { type DurationInput, type SizeInput } from '../support/index.ts';
/** A variable that was set to something its reader could not use. Boot reports all of them together. */
export interface EnvProblem {
    readonly key: string;
    readonly message: string;
}
/** Typed access to environment variables. An empty value counts as unset. */
export interface Env {
    string(key: string): string | undefined;
    string(key: string, fallback: string): string;
    number(key: string): number | undefined;
    number(key: string, fallback: number): number;
    /** Accepts true/false, 1/0, yes/no and on/off, in any case. */
    boolean(key: string, fallback: boolean): boolean;
    enum<const V extends readonly string[]>(key: string, values: V, fallback: V[number]): V[number];
    duration(key: string, fallback: DurationInput): Temporal.Duration;
    bytes(key: string, fallback: SizeInput): number;
    /** A comma-separated list; items are trimmed and empty ones dropped. */
    list(key: string, fallback?: readonly string[]): readonly string[];
    url(key: string): URL | undefined;
    url(key: string, fallback: string): URL;
    /** A variable the application cannot start without. Missing is a startup problem; until then it reads as ''. */
    required(key: string): string;
    has(key: string): boolean;
}
export type EnvValues = Readonly<Record<string, string | undefined>>;
/**
 * An `Env` over a fixed set of values, collecting problems instead of throwing. `found` are problems already found in
 * the values' sources (an .env file that could not be read as it was meant), reported with the rest.
 */
export declare function createEnv(values: EnvValues, found?: readonly EnvProblem[]): Env & {
    problems(): readonly EnvProblem[];
};
/**
 * Expands `${NAME}` in the values of an .env file, once, left to right. A reference resolves to the variable from a
 * higher-priority source (the process environment, test overrides) when it is set there, else to an earlier value of
 * the same file, else to ''. `\${` is kept as a literal `${`.
 */
export declare function interpolate(file: Readonly<Record<string, string>>, higher: EnvValues): Record<string, string>;
/**
 * The environment of this process, for starting another program with it (`schema:dump` runs `pg_dump`, `mimar dev` the
 * server), or to see what started this one (`mimar dev` sets MIMAR_DEV). Configuration never reads it directly: it
 * goes through `resolveEnvironment()`.
 */
export declare function processEnvironment(): EnvValues;
export interface EnvironmentSources {
    /** The application's root folder, where `.env` lives. */
    basePath: string;
    /** Values that win over everything: a test's or a fresh application's overrides. */
    overrides?: EnvValues;
    /** The process environment. Defaults to `process.env`. */
    processEnv?: EnvValues;
}
export interface ResolvedEnvironment {
    readonly values: EnvValues;
    /** The .env file that was read, if any. */
    readonly file: string | null;
    /** What is wrong with that file, for `createEnv` to report with the rest. */
    readonly problems: readonly EnvProblem[];
}
/**
 * Merges the sources, lowest priority first: `.env` (or `.env.testing` when APP_ENV is `testing` and that file exists),
 * then the process environment, then the overrides.
 */
export declare function resolveEnvironment({ basePath, overrides, processEnv }: EnvironmentSources): ResolvedEnvironment;
