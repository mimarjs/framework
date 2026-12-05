// Page props typed from the handler that renders the page: `PageProps<typeof show>`. Nothing is generated; the types
// follow what inertia.middleware() does to the props (prop kinds, functions, shared props) and what toWire sends.
import type { Password } from '../hash/index.ts'
import type { UploadedFile, Validates } from '../http/index.ts'
import type { InertiaMiddleware, InertiaProp, InertiaResponse } from '../inertia/index.ts'
import type { Register, Simplify } from '../support/index.ts'
import type { Input } from '../validation/index.ts'
import type { Wire, WireValueObject } from './wire.ts'

/** The props a handler passes to `inertia.render()`, before they are resolved; the union of them when it renders several pages. */
export type PropsOf<H> = H extends (...args: never) => infer R ? Rendered<Awaited<R>> : never

type Rendered<R> = R extends InertiaResponse<string, infer P> ? P : never

/** Whether the page's first render can be without the prop: optional and deferred props, also from a function. */
type Absent<P> = P extends InertiaProp<unknown, true> ? true : P extends (...args: never) => infer R ? Absent<Awaited<R>> : false

/**
 * A prop as the middleware resolves it: a prop kind gives its value, a function its result, a promise what it holds,
 * and plain objects and arrays are resolved inside. Objects the wire converts whole (rows, paginators, Temporal values)
 * are values.
 */
type Resolved<T> = unknown extends T
    ? T
    : T extends InertiaProp<infer V, boolean>
      ? Resolved<V>
      : T extends (...args: never) => infer R
        ? Resolved<Awaited<R>>
        : T extends PromiseLike<infer V>
          ? Resolved<V>
          : T extends WireValueObject
            ? T
            : T extends readonly unknown[]
              ? { -readonly [I in keyof T]: Resolved<T[I]> }
              : T extends object
                ? ResolvedObject<T>
                : T

type ResolvedObject<T> = Simplify<
    { [K in keyof T as true extends Absent<T[K]> ? never : K]: Resolved<T[K]> } & {
        [K in keyof T as true extends Absent<T[K]> ? K : never]?: Resolved<T[K]>
    }
>

/** Props as the page receives them. */
type PageObject<T> = Wire<Resolved<T>>

type ShareOf<M> = M extends InertiaMiddleware<infer S> ? (unknown extends S ? {} : S) : {}

/**
 * The props every page receives from the `share` function of the application's Inertia middleware, which
 * `interface Register { inertia: typeof HandleInertiaRequests }` names in bootstrap/app.ts.
 */
export type SharedProps = Register extends { readonly inertia: infer M } ? PageObject<ShareOf<M>> : {}

/** The props of a page rendered by `H`: `PageProps<typeof show>`, or `PageProps<typeof create | typeof edit>`. */
export type PageProps<H> = H extends unknown ? PagePropsOf<PropsOf<H>> : never

type PagePropsOf<P> = [P] extends [never]
    ? never
    : P extends unknown
      ? Simplify<Omit<{ errors: Record<string, string> } & SharedProps, keyof PageObject<P>> & PageObject<P>>
      : never

/**
 * What a form sends for an input, by its rules: dates and times as strings, a password as a string, an upload as a
 * `File`. Types `useForm<InputOf<typeof StorePost>>()`.
 */
export type InputOf<I> = I extends Validates<infer T> ? FormValue<T> : I extends Input<infer T> ? FormValue<T> : never

type FormValue<T> = T extends Password
    ? string
    : T extends UploadedFile
      ? File
      : T extends
              | Temporal.Instant
              | Temporal.PlainDate
              | Temporal.PlainTime
              | Temporal.PlainDateTime
              | Temporal.ZonedDateTime
              | Temporal.Duration
              | bigint
        ? string
        : T extends string | number | boolean | null | undefined
          ? T
          : T extends readonly unknown[]
            ? { -readonly [I in keyof T]: FormValue<T[I]> }
            : T extends object
              ? { -readonly [K in keyof T]: FormValue<T[K]> }
              : T
