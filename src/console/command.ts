// Defining commands: `defineCommand({ name, description, args, flags, run })`, with typed arguments and flags.
import { MimarError } from '../errors/index.ts'
import type { Io } from './io.ts'

const commandBrand = Symbol.for('mimar.command')
const valueType = Symbol('value type')

type Kind = 'string' | 'number' | 'enum' | 'boolean'

interface Spec {
    readonly kind: Kind
    readonly description: string
    readonly values: readonly string[]
    readonly optional: boolean
    readonly hasDefault: boolean
    readonly defaultValue: unknown
    readonly variadic: boolean
    readonly repeatable: boolean
    readonly short: string | null
}

/** A positional argument. `T` is the type `run` receives. */
export interface Arg<T> {
    readonly spec: Spec
    readonly [valueType]?: T
    /** The argument may be left out. */
    optional(): Arg<T | undefined>
    /** The value when the argument is left out. */
    default(value: NonNullable<T>): Arg<NonNullable<T>>
    /** Takes every remaining argument (last argument only). */
    variadic(): Arg<NonNullable<T>[]>
}

/** A `--name` option. `T` is the type `run` receives. */
export interface Flag<T> {
    readonly spec: Spec
    readonly [valueType]?: T
    optional(): Flag<T | undefined>
    default(value: NonNullable<T>): Flag<NonNullable<T>>
    /** May be given several times; `run` receives an array. */
    repeatable(): Flag<NonNullable<T>[]>
    /** A one-letter alias: `-f`. */
    short(letter: string): Flag<T>
}

function spec(kind: Kind, description: string, values: readonly string[] = []): Spec {
    return {
        kind,
        description,
        values,
        optional: false,
        hasDefault: kind === 'boolean',
        defaultValue: kind === 'boolean' ? false : undefined,
        variadic: false,
        repeatable: false,
        short: null,
    }
}

function makeArg<T>(base: Spec): Arg<T> {
    return Object.freeze({
        spec: Object.freeze(base),
        optional: () => makeArg<T | undefined>({ ...base, optional: true }),
        default: (value: NonNullable<T>) => makeArg<NonNullable<T>>({ ...base, optional: true, hasDefault: true, defaultValue: value }),
        variadic: () => makeArg<NonNullable<T>[]>({ ...base, variadic: true }),
    })
}

function makeFlag<T>(base: Spec): Flag<T> {
    return Object.freeze({
        spec: Object.freeze(base),
        optional: () => makeFlag<T | undefined>({ ...base, optional: true }),
        default: (value: NonNullable<T>) => makeFlag<NonNullable<T>>({ ...base, optional: true, hasDefault: true, defaultValue: value }),
        repeatable: () => makeFlag<NonNullable<T>[]>({ ...base, repeatable: true, optional: true }),
        short: (letter: string) => {
            if (!/^[A-Za-z]$/.test(letter)) throw new MimarError('E_INVALID_FLAG', `A short flag is one letter, not "${letter}".`)
            return makeFlag<T>({ ...base, short: letter })
        },
    })
}

/** Positional arguments, in declaration order. */
export const arg = Object.freeze({
    string: (description: string) => makeArg<string>(spec('string', description)),
    number: (description: string) => makeArg<number>(spec('number', description)),
    enum: <const V extends readonly string[]>(values: V, description: string) => makeArg<V[number]>(spec('enum', description, values)),
})

/** `--name` options. A boolean flag also accepts `--no-name`. */
export const flag = Object.freeze({
    boolean: (description: string) => makeFlag<boolean>(spec('boolean', description)),
    string: (description: string) => makeFlag<string>(spec('string', description)),
    number: (description: string) => makeFlag<number>(spec('number', description)),
    enum: <const V extends readonly string[]>(values: V, description: string) => makeFlag<V[number]>(spec('enum', description, values)),
})

type ValueOf<D> = D extends Arg<infer T> ? T : D extends Flag<infer T> ? T : never
type Values<D> = { [K in keyof D]: ValueOf<D[K]> }

export interface CommandContext<A, F> {
    readonly args: Values<A>
    readonly flags: Values<F>
    readonly io: Io
}

export interface CommandDefinition<
    A extends Record<string, Arg<unknown>> = Record<string, Arg<unknown>>,
    F extends Record<string, Flag<unknown>> = Record<string, Flag<unknown>>,
> {
    readonly [commandBrand]: true
    readonly name: string
    readonly description: string
    readonly args: A
    readonly flags: F
    /** Exit code 0 when it returns nothing, the number when it returns one, 1 when it throws. */
    readonly run: (context: CommandContext<A, F>) => void | number | Promise<void | number>
    readonly hidden: boolean
    /** Runs until it is stopped, as a server or a worker does: it is not traced, and the work it does starts traces of its own. */
    readonly longRunning: boolean
}

export type AnyCommand = CommandDefinition<any, any>

const namePattern = /^[a-z][a-z0-9-]*(:[a-z0-9][a-z0-9-]*)*$/

/** Defines a console command. Commands in app/console/commands/ are discovered; a package adds its own with app.add(). */
export function defineCommand<
    const A extends Record<string, Arg<unknown>> = {},
    const F extends Record<string, Flag<unknown>> = {},
>(definition: {
    name: string
    description: string
    args?: A
    flags?: F
    hidden?: boolean
    /** Runs until it is stopped, as a server or a worker does: it is not traced, and the work it does starts traces of its own. */
    longRunning?: boolean
    run: (context: CommandContext<A, F>) => void | number | Promise<void | number>
}): CommandDefinition<A, F> {
    if (!namePattern.test(definition.name)) {
        throw new MimarError(
            'E_INVALID_COMMAND_NAME',
            `"${definition.name}" is not a command name. Use lowercase words with dashes, grouped with colons: posts:publish, cache:clear.`,
        )
    }
    const args = (definition.args ?? {}) as A
    const entries = Object.entries(args) as [string, Arg<unknown>][]
    entries.forEach(([name, one], index) => {
        if (one.spec.variadic && index !== entries.length - 1) {
            throw new MimarError('E_INVALID_COMMAND', `${definition.name}: the variadic argument \`${name}\` must be the last one.`)
        }
        const later = entries.slice(0, index).find(([, earlier]) => earlier.spec.optional)
        if (later && !one.spec.optional) {
            throw new MimarError(
                'E_INVALID_COMMAND',
                `${definition.name}: the required argument \`${name}\` comes after the optional \`${later[0]}\`. Put required arguments first.`,
            )
        }
    })
    return Object.freeze({
        [commandBrand]: true as const,
        name: definition.name,
        description: definition.description,
        args,
        flags: (definition.flags ?? {}) as F,
        run: definition.run,
        hidden: definition.hidden ?? false,
        longRunning: definition.longRunning ?? false,
    })
}

export function isCommand(value: unknown): value is AnyCommand {
    return typeof value === 'object' && value !== null && commandBrand in value
}

export type { Spec as ParameterSpec }
