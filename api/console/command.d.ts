import type { Io } from './io.ts';
declare const commandBrand: unique symbol;
declare const valueType: unique symbol;
type Kind = 'string' | 'number' | 'enum' | 'boolean';
interface Spec {
    readonly kind: Kind;
    readonly description: string;
    readonly values: readonly string[];
    readonly optional: boolean;
    readonly hasDefault: boolean;
    readonly defaultValue: unknown;
    readonly variadic: boolean;
    readonly repeatable: boolean;
    readonly short: string | null;
}
/** A positional argument. `T` is the type `run` receives. */
export interface Arg<T> {
    readonly spec: Spec;
    readonly [valueType]?: T;
    /** The argument may be left out. */
    optional(): Arg<T | undefined>;
    /** The value when the argument is left out. */
    default(value: NonNullable<T>): Arg<NonNullable<T>>;
    /** Takes every remaining argument (last argument only). */
    variadic(): Arg<NonNullable<T>[]>;
}
/** A `--name` option. `T` is the type `run` receives. */
export interface Flag<T> {
    readonly spec: Spec;
    readonly [valueType]?: T;
    optional(): Flag<T | undefined>;
    default(value: NonNullable<T>): Flag<NonNullable<T>>;
    /** May be given several times; `run` receives an array. */
    repeatable(): Flag<NonNullable<T>[]>;
    /** A one-letter alias: `-f`. */
    short(letter: string): Flag<T>;
}
/** Positional arguments, in declaration order. */
export declare const arg: Readonly<{
    string: (description: string) => Arg<string>;
    number: (description: string) => Arg<number>;
    enum: <const V extends readonly string[]>(values: V, description: string) => Arg<V[number]>;
}>;
/** `--name` options. A boolean flag also accepts `--no-name`. */
export declare const flag: Readonly<{
    boolean: (description: string) => Flag<boolean>;
    string: (description: string) => Flag<string>;
    number: (description: string) => Flag<number>;
    enum: <const V extends readonly string[]>(values: V, description: string) => Flag<V[number]>;
}>;
type ValueOf<D> = D extends Arg<infer T> ? T : D extends Flag<infer T> ? T : never;
type Values<D> = {
    [K in keyof D]: ValueOf<D[K]>;
};
export interface CommandContext<A, F> {
    readonly args: Values<A>;
    readonly flags: Values<F>;
    readonly io: Io;
}
export interface CommandDefinition<A extends Record<string, Arg<unknown>> = Record<string, Arg<unknown>>, F extends Record<string, Flag<unknown>> = Record<string, Flag<unknown>>> {
    readonly [commandBrand]: true;
    readonly name: string;
    readonly description: string;
    readonly args: A;
    readonly flags: F;
    /** Exit code 0 when it returns nothing, the number when it returns one, 1 when it throws. */
    readonly run: (context: CommandContext<A, F>) => void | number | Promise<void | number>;
    readonly hidden: boolean;
    /** Runs until it is stopped, as a server or a worker does: it is not traced, and the work it does starts traces of its own. */
    readonly longRunning: boolean;
}
export type AnyCommand = CommandDefinition<any, any>;
/** Defines a console command. Commands in app/console/commands/ are discovered; a package adds its own with app.add(). */
export declare function defineCommand<const A extends Record<string, Arg<unknown>> = {}, const F extends Record<string, Flag<unknown>> = {}>(definition: {
    name: string;
    description: string;
    args?: A;
    flags?: F;
    hidden?: boolean;
    /** Runs until it is stopped, as a server or a worker does: it is not traced, and the work it does starts traces of its own. */
    longRunning?: boolean;
    run: (context: CommandContext<A, F>) => void | number | Promise<void | number>;
}): CommandDefinition<A, F>;
export declare function isCommand(value: unknown): value is AnyCommand;
export type { Spec as ParameterSpec };
