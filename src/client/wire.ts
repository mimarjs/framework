// The type of what the browser receives. `Wire<T>` follows `toWire` in mimarjs/http rule by rule; the two are tested
// against one table, so they cannot drift.
import type { Password } from '../hash/index.ts'
import type { toWireSymbol } from '../http/index.ts'
import type { HidesColumns } from '../model/index.ts'
import type { Simplify } from '../support/index.ts'

type TemporalValue =
    | Temporal.Instant
    | Temporal.PlainDate
    | Temporal.PlainTime
    | Temporal.PlainDateTime
    | Temporal.ZonedDateTime
    | Temporal.Duration

/** Objects `toWire` converts as a whole rather than key by key. Props inside them are values, never resolved. */
export type WireValueObject =
    | HidesColumns
    | { [toWireSymbol](): unknown }
    | { toJSON(...args: never): unknown }
    | ReadonlyMap<unknown, unknown>
    | ReadonlySet<unknown>
    | Uint8Array
    | Float32Array

/**
 * A server value's type → the type the browser receives, once `toWire` and JSON have been through it:
 *
 * - Temporal values and `bigint` become strings, a `Uint8Array` a base64 string, a `Float32Array` (a vector column)
 *   an array of numbers
 * - a model row keeps its columns and loaded relationships, without hidden columns and methods
 * - `toJSON()` is followed (paginators, `Date`); a Map becomes an object, a Set an array
 * - functions and `undefined` are dropped from objects (a key that may be `undefined` becomes optional), and are
 *   `null` in arrays
 * - `toWire` refuses a `Password`, so it is `never`
 */
// biome-ignore lint/suspicious/noExplicitAny: `any` in, `any` out: an untyped value stays untyped
export type Wire<T> = 0 extends 1 & T ? any : unknown extends T ? unknown : WireOf<T>

type WireOf<T> = T extends Password
    ? never
    : T extends string | number | boolean | null | undefined
      ? T
      : T extends bigint
        ? string
        : T extends symbol | ((...args: never) => unknown)
          ? undefined
          : T extends HidesColumns<infer Hidden>
            ? WireObject<T, Hidden>
            : T extends { [toWireSymbol](): infer J }
              ? Wire<J>
              : T extends TemporalValue | Uint8Array
                ? string
                : T extends Float32Array
                  ? number[]
                  : T extends ReadonlyMap<unknown, infer V>
                    ? { [key: string]: Exclude<Wire<V>, undefined> }
                    : T extends ReadonlySet<infer V>
                      ? WireItem<V>[]
                      : T extends { toJSON(...args: never): infer J }
                        ? Wire<J>
                        : T extends readonly unknown[]
                          ? { -readonly [I in keyof T]: WireItem<T[I]> }
                          : T extends object
                            ? WireObject<T, never>
                            : never

/** In an array, what JSON cannot hold becomes null. */
type WireItem<T> = undefined extends Wire<T> ? Exclude<Wire<T>, undefined> | null : Wire<T>

/** Whether a key is left out (`drop`), may be missing (`optional`) or is always there (`required`). */
type Presence<T, K extends keyof T> = [Wire<T[K]>] extends [never]
    ? 'required'
    : Wire<T[K]> extends undefined
      ? 'drop'
      : undefined extends Wire<T[K]>
        ? 'optional'
        : {} extends Pick<T, K>
          ? 'optional'
          : 'required'

type Kept<K, Hidden> = K extends symbol | Hidden ? false : true

type WireObject<T, Hidden> = Simplify<
    {
        -readonly [K in keyof T as Kept<K, Hidden> extends true ? (Presence<T, K> extends 'required' ? K : never) : never]-?: Wire<T[K]>
    } & {
        -readonly [K in keyof T as Kept<K, Hidden> extends true ? (Presence<T, K> extends 'optional' ? K : never) : never]?: Exclude<
            Wire<T[K]>,
            undefined
        >
    }
>
