// Type utilities shared by every module.

/** Flattens an intersection into one object type, so editor hovers show fields instead of type algebra. */
export type Simplify<T> = { [K in keyof T]: T[K] } & {}

/** Any value `JSON.stringify` writes and `JSON.parse` gives back unchanged. */
export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue }

/** A JSON object. */
export type JsonObject = { [key: string]: JsonValue }

type Opaque =
    | string
    | number
    | boolean
    | bigint
    | symbol
    | null
    | undefined
    | ((...args: never[]) => unknown)
    | Date
    | RegExp
    | URL
    | Temporal.Duration
    | Temporal.Instant
    | Temporal.PlainDate
    | Temporal.PlainTime
    | Temporal.PlainDateTime
    | Temporal.ZonedDateTime

/** Makes every property of a configuration section writable, recursively, for the `config` hooks that change it. */
export type Draft<T> = T extends Opaque
    ? T
    : T extends readonly (infer Item)[]
      ? Draft<Item>[]
      : T extends object
        ? { -readonly [K in keyof T]: Draft<T[K]> }
        : T

/** Makes every property read-only, recursively: the shape of configuration after boot. Values such as durations stay as they are. */
export type Frozen<T> = T extends Opaque
    ? T
    : T extends readonly (infer Item)[]
      ? readonly Frozen<Item>[]
      : T extends object
        ? { readonly [K in keyof T]: Frozen<T[K]> }
        : T

/** Freezes an object and everything reachable from it. */
export function deepFreeze<T>(value: T): Frozen<T> {
    if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
        Object.freeze(value)
        for (const key of Reflect.ownKeys(value)) deepFreeze((value as Record<PropertyKey, unknown>)[key])
    }
    return value as Frozen<T>
}

/**
 * A container key: a class, or an abstract class used as a contract. The key's instance type is what `resolve` returns.
 * (`never[]` accepts every constructor signature without `any`.)
 */
export type Key<T> = abstract new (...args: never[]) => T

/** The name a key is shown by in messages. */
export function keyName(key: Key<unknown>): string {
    return key.name || 'an anonymous class'
}

/** Whether a value is JSON data: plain objects, arrays, strings, finite numbers, booleans and null. Cycles are not. */
export function isJsonValue(value: unknown, ancestors = new Set<object>()): value is JsonValue {
    if (value === null || typeof value === 'string' || typeof value === 'boolean') return true
    if (typeof value === 'number') return Number.isFinite(value)
    if (typeof value !== 'object' || ancestors.has(value)) return false
    const prototype = Object.getPrototypeOf(value)
    if (!Array.isArray(value) && prototype !== Object.prototype && prototype !== null) return false
    ancestors.add(value)
    const valid = Object.values(value).every((item) => isJsonValue(item, ancestors))
    ancestors.delete(value)
    return valid
}
