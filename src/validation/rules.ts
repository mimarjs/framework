// Rules: `v.string().required().max(255)`. Each rule is immutable; every method returns a new rule. One implementation
// (RuleImpl) sits behind typed interfaces per kind, so `v.number()` offers number methods and its output is a number.
import { MimarError } from '../errors/index.ts'
import { Password } from '../hash/index.ts'
import { UploadedFile } from '../http/index.ts'
import { parseSizeBytes, type SizeInput, type Simplify } from '../support/index.ts'
import type { AnyModel, ColumnName, Query } from '../model/index.ts'
import { attributeName, english, fill, type Messages } from './messages.ts'
import { presenceOf, type UniqueOptions } from './presence.ts'
import { type CustomRuleName, type CustomRules, currentRegistry, type ValidationRegistry } from './registry.ts'
import type { StandardSchemaV1 } from './standard.ts'

declare const outputType: unique symbol

/** A message for one rule, or messages by rule name: `.message('Pick a title.')`, `.message({ max: 'Too long.' })`. */
export type RuleMessage = string | Readonly<Record<string, string>>

/** The names of the rules providers added (`CustomRules`) that check a value of type `T`. */
export type CustomRuleFor<T> = { [N in CustomRuleName]: [T] extends [CustomRules[N]] ? N : never }[CustomRuleName]

/**
 * A rule. `T` is the value once present; `R` whether blank input fails instead of becoming null; `S` whether the key
 * may be left out of the request entirely.
 */
export interface Rule<T, R extends boolean = false, S extends boolean = false>
    extends StandardSchemaV1<unknown, R extends true ? T : T | null> {
    readonly [outputType]?: [T, R, S]
    /** Blank or missing input fails, instead of becoming null. */
    required(): Rule<T, true, S>
    /** The key may be absent (for PATCH: absent means "leave it", null means "clear it"). */
    sometimes(): Rule<T, R, true>
    /** A custom rule: return a message to fail. May be async. */
    check(rule: (value: T) => string | undefined | void | Promise<string | undefined | void>): this
    /**
     * A rule a provider registered by name with `app.validation().rule()`: `v.string().rule('vatNumber')`. It fails with
     * the message registered for its name, which `.message({ vatNumber: … })` and the input's `messages()` can change.
     */
    rule(name: CustomRuleFor<T>): this
    message(message: RuleMessage): this
    /** The name used in messages, instead of the key in words. */
    label(text: string): this
    requiredIf(field: string, value: unknown): this
    requiredUnless(field: string, value: unknown): this
    requiredWith(...fields: string[]): this
    requiredWithout(...fields: string[]): this
    prohibitedIf(field: string, value: unknown): this
    excludeIf(field: string, value: unknown): this
}

export type AnyRule = Rule<unknown, boolean, boolean>

export interface StringRule<R extends boolean = false, S extends boolean = false> extends Rule<string, R, S> {
    required(): StringRule<true, S>
    sometimes(): StringRule<R, true>
    min(length: number): this
    max(length: number): this
    length(length: number): this
    email(): this
    url(): this
    uuid(): this
    ulid(): this
    ip(): this
    alpha(): this
    alphaNum(): this
    alphaDash(): this
    regex(pattern: RegExp): this
    startsWith(...prefixes: string[]): this
    endsWith(...suffixes: string[]): this
    in(...values: string[]): this
    notIn(...values: string[]): this
    /** Lowercases the value (an email address, a username). */
    lowercase(): this
    uppercase(): this
    /** Strings are trimmed unless this is `trim(false)`. */
    trim(enabled: boolean): this
    /** Must equal the `<field>Confirmation` field. */
    confirmed(): this
    same(field: string): this
    different(field: string): this
    timezone(): this
    hexColor(): this
    json(): this
    /** No row of the model holds the value: `.unique(User, 'email')`, `.unique(User, 'email', { ignore: user })`. */
    unique<M extends AnyModel>(model: M, column: ColumnName<M>, options?: UniqueOptions<M>): this
    /** A row of the model holds the value in `column` (default: the primary key), among the rows `constrain` leaves. */
    exists<M extends AnyModel>(model: M, column?: ColumnName<M>, constrain?: (query: Query<M>) => Query<M>): this
}

export interface NumberRule<R extends boolean = false, S extends boolean = false> extends Rule<number, R, S> {
    required(): NumberRule<true, S>
    sometimes(): NumberRule<R, true>
    min(value: number): this
    max(value: number): this
    between(min: number, max: number): this
    integer(): this
    positive(): this
    multipleOf(value: number): this
    gt(field: string): this
    gte(field: string): this
    lt(field: string): this
    lte(field: string): this
    digits(count: number): this
    in(...values: number[]): this
    /** No row of the model holds the value: `.unique(Team, 'number')`. */
    unique<M extends AnyModel>(model: M, column: ColumnName<M>, options?: UniqueOptions<M>): this
    /** A row of the model holds the value in `column` (default: the primary key): `v.number().exists(Category)`. */
    exists<M extends AnyModel>(model: M, column?: ColumnName<M>, constrain?: (query: Query<M>) => Query<M>): this
}

export interface BooleanRule<R extends boolean = false, S extends boolean = false> extends Rule<boolean, R, S> {
    required(): BooleanRule<true, S>
    sometimes(): BooleanRule<R, true>
    /** Must be true (terms of service). */
    accepted(): this
    declined(): this
}

type Comparable = Temporal.PlainDate | Temporal.Instant | Temporal.PlainTime

export interface TemporalRule<T extends Comparable, R extends boolean = false, S extends boolean = false> extends Rule<T, R, S> {
    required(): TemporalRule<T, true, S>
    sometimes(): TemporalRule<T, R, true>
    /** After a value, or after another field: `.after('startsOn')`. */
    after(value: T | string): this
    afterOrEqual(value: T | string): this
    before(value: T | string): this
    beforeOrEqual(value: T | string): this
    past(): this
    future(): this
}

export interface ArrayRule<T, R extends boolean = false, S extends boolean = false> extends Rule<T[], R, S> {
    required(): ArrayRule<T, true, S>
    sometimes(): ArrayRule<T, R, true>
    min(count: number): this
    max(count: number): this
    length(count: number): this
    distinct(): this
}

export interface RecordRule<T, R extends boolean = false, S extends boolean = false> extends Rule<Record<string, T>, R, S> {
    required(): RecordRule<T, true, S>
    sometimes(): RecordRule<T, R, true>
    maxKeys(count: number): this
}

export interface PasswordRule<R extends boolean = false, S extends boolean = false> extends Rule<Password, R, S> {
    required(): PasswordRule<true, S>
    sometimes(): PasswordRule<R, true>
    min(length: number): this
    letters(): this
    mixedCase(): this
    numbers(): this
    symbols(): this
    confirmed(): this
}

export interface FileRule<R extends boolean = false, S extends boolean = false> extends Rule<UploadedFile, R, S> {
    required(): FileRule<true, S>
    sometimes(): FileRule<R, true>
    /** The largest file: `'2mb'`. */
    maxSize(size: SizeInput): this
    /** Allowed detected types: `'image/png'`, `'application/pdf'`, or `'image/*'`. */
    mimes(...types: string[]): this
    /** Allowed extensions of the detected type (never the client's file name). */
    extensions(...extensions: string[]): this
    /**
     * An image that cannot run script: JPEG, PNG, GIF, WebP, AVIF, HEIC or HEIF, BMP or ICO. `{ svg: true }` takes SVG
     * too, a document that runs script when opened on its own: serve such files from another domain, or as downloads.
     */
    image(options?: { svg?: boolean }): this
    dimensions(limits: {
        minWidth?: number
        maxWidth?: number
        minHeight?: number
        maxHeight?: number
        width?: number
        height?: number
    }): this
}

export type Shape = Readonly<Record<string, AnyRule>>

export type RuleOutput<R> = R extends Rule<infer T, infer Required, boolean> ? (Required extends true ? T : T | null) : never
type SometimesKeys<S extends Shape> = { [K in keyof S]: S[K] extends Rule<unknown, boolean, true> ? K : never }[keyof S]

/** The validated value of a shape: exactly its keys, typed by their rules. */
export type Output<S extends Shape> = Simplify<
    { -readonly [K in Exclude<keyof S, SometimesKeys<S>>]: RuleOutput<S[K]> } & { -readonly [K in SometimesKeys<S>]?: RuleOutput<S[K]> }
>

// ─── implementation ───────────────────────────────────────────────────────────────────────────────────────────────

type Kind =
    | 'string'
    | 'number'
    | 'boolean'
    | 'date'
    | 'instant'
    | 'time'
    | 'enum'
    | 'literal'
    | 'array'
    | 'object'
    | 'record'
    | 'password'
    | 'json'
    | 'file'
    | 'any'

/** Where input came from: forms and query strings are coerced from text; JSON and data are taken as they are. */
export type Source = 'form' | 'query' | 'json' | 'data'

export interface Context {
    readonly source: Source
    /** The whole input, for rules that compare fields. */
    readonly root: unknown
    readonly messages: Messages
    /** Input-level messages: `field.rule` or `field`. */
    readonly overrides: Readonly<Record<string, string>>
    readonly now: () => Temporal.Instant
    readonly errors: Map<string, string[]>
    readonly stopOnFirstFailure: boolean
    /** What the application's providers registered: rules by name, the password defaults. Null outside an application. */
    readonly registry: ValidationRegistry | null
}

type Verdict = string | null | Promise<string | null>
interface Check {
    readonly name: string
    readonly params: Readonly<Record<string, unknown>>
    readonly test: (value: never, context: Context, path: string) => boolean | Verdict | Promise<boolean>
    /** A query: runs after the field's other checks, and only when they passed. */
    readonly database: boolean
}
type Condition =
    | { readonly kind: 'requiredIf' | 'requiredUnless' | 'prohibitedIf' | 'excludeIf'; readonly field: string; readonly value: unknown }
    | { readonly kind: 'requiredWith' | 'requiredWithout'; readonly fields: readonly string[] }

interface State {
    readonly kind: Kind
    readonly required: boolean
    readonly sometimes: boolean
    readonly checks: readonly Check[]
    readonly conditions: readonly Condition[]
    readonly messages: Readonly<Record<string, string>>
    readonly label: string | null
    readonly trim: boolean
    readonly transform: ((value: string) => string) | null
    readonly values: readonly unknown[]
    readonly item: RuleImpl | null
    readonly shape: Readonly<Record<string, RuleImpl>> | null
    /** A password rule that checks the application's password defaults: `v.password()` until a strength method is called. */
    readonly passwordDefaults: boolean
}

function sizeOf(value: unknown): number {
    if (typeof value === 'number') return value
    if (value instanceof Password) return [...value.expose()].length
    if (Array.isArray(value)) return value.length
    if (typeof value === 'string') return [...value].length
    return Number.NaN
}

const blank = (value: unknown) => value === undefined || value === null || (typeof value === 'string' && value.trim() === '')

/** Reads a dotted path (`meta.canonical`, `tags.0`) from plain data. */
export function valueAt(data: unknown, path: string): unknown {
    let current: unknown = data
    for (const key of path.split('.')) {
        if (current === null || typeof current !== 'object') return undefined
        current = (current as Record<string, unknown>)[key]
    }
    return current
}

const patterns: Readonly<Record<string, RegExp>> = Object.freeze({
    email: /^[^\s@]+@[^\s@]+\.[^\s@]+$/,
    uuid: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    ulid: /^[0-9A-HJKMNP-TV-Z]{26}$/i,
    alpha: /^\p{L}+$/u,
    alphaNum: /^[\p{L}\p{N}]+$/u,
    alphaDash: /^[\p{L}\p{N}_-]+$/u,
    hexColor: /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i,
})

function isIp(value: string): boolean {
    if (/^(\d{1,3})(\.\d{1,3}){3}$/.test(value)) return value.split('.').every((part) => Number(part) <= 255)
    return /^[0-9a-f:]+$/i.test(value) && value.includes(':') && value.split('::').length <= 2
}

function compare(a: Comparable, b: Comparable): number {
    if (a instanceof Temporal.Instant && b instanceof Temporal.Instant) return Temporal.Instant.compare(a, b)
    if (a instanceof Temporal.PlainDate && b instanceof Temporal.PlainDate) return Temporal.PlainDate.compare(a, b)
    return Temporal.PlainTime.compare(a as Temporal.PlainTime, b as Temporal.PlainTime)
}

export class RuleImpl {
    readonly state: State

    constructor(state: Partial<State> & { kind: Kind }) {
        this.state = Object.freeze({
            required: false,
            sometimes: false,
            checks: [],
            conditions: [],
            messages: {},
            label: null,
            trim: true,
            transform: null,
            values: [],
            item: null,
            shape: null,
            passwordDefaults: false,
            ...state,
        })
    }

    #with(change: Partial<State>): this {
        return new RuleImpl({ ...this.state, ...change }) as this
    }

    #check(name: string, params: Record<string, unknown>, test: Check['test'], database = false): this {
        return this.#with({ checks: [...this.state.checks, { name, params, test, database }] })
    }

    /**
     * A bound replaces an earlier one of its kind: `v.password().min(1)` lifts the default minimum of 8. On a password,
     * it is the rule's own strength, so the application's password defaults no longer apply.
     */
    #bound(name: string, params: Record<string, unknown>, test: Check['test']): this {
        return this.#with({
            checks: [...this.state.checks.filter((check) => check.name !== name), { name, params, test, database: false }],
            passwordDefaults: false,
        })
    }

    /** A strength check of a password: the rule states its own strength, so the password defaults no longer apply. */
    #strength(name: string, test: Check['test']): this {
        return this.#with({ checks: [...this.state.checks, { name, params: {}, test, database: false }], passwordDefaults: false })
    }

    required() {
        return this.#with({ required: true })
    }
    sometimes() {
        return this.#with({ sometimes: true })
    }
    check(rule: (value: never) => string | undefined | void | Promise<string | undefined | void>) {
        return this.#check('custom', {}, async (value) => (await rule(value)) ?? null)
    }
    rule(name: string) {
        if (typeof name !== 'string' || name === '') {
            throw new MimarError(
                'E_INVALID_RULE',
                ".rule() takes the name a provider registered the rule under: v.string().rule('vatNumber').",
            )
        }
        return this.#check(name, {}, async (value: never, context) => (await registeredRule(name, context).passes(value)) === true)
    }
    message(message: RuleMessage) {
        return this.#with({ messages: typeof message === 'string' ? { '*': message } : { ...this.state.messages, ...message } })
    }
    label(text: string) {
        return this.#with({ label: text })
    }
    requiredIf(field: string, value: unknown) {
        return this.#with({ conditions: [...this.state.conditions, { kind: 'requiredIf', field, value }] })
    }
    requiredUnless(field: string, value: unknown) {
        return this.#with({ conditions: [...this.state.conditions, { kind: 'requiredUnless', field, value }] })
    }
    requiredWith(...fields: string[]) {
        return this.#with({ conditions: [...this.state.conditions, { kind: 'requiredWith', fields }] })
    }
    requiredWithout(...fields: string[]) {
        return this.#with({ conditions: [...this.state.conditions, { kind: 'requiredWithout', fields }] })
    }
    prohibitedIf(field: string, value: unknown) {
        return this.#with({ conditions: [...this.state.conditions, { kind: 'prohibitedIf', field, value }] })
    }
    excludeIf(field: string, value: unknown) {
        return this.#with({ conditions: [...this.state.conditions, { kind: 'excludeIf', field, value }] })
    }

    // sizes: strings and passwords by length, numbers by value, lists by count
    min(limit: number) {
        return this.#bound(`min.${this.state.kind}`, { min: limit }, (value: unknown) => sizeOf(value) >= limit)
    }
    max(limit: number) {
        return this.#bound(`max.${this.state.kind}`, { max: limit }, (value: unknown) => sizeOf(value) <= limit)
    }
    length(size: number) {
        return this.#check(`length.${this.state.kind}`, { size }, (value: unknown) => sizeOf(value) === size)
    }
    between(min: number, max: number) {
        return this.#check('between.number', { min, max }, (value: number) => value >= min && value <= max)
    }
    maxKeys(count: number) {
        return this.#check('maxKeys.record', { max: count }, (value: object) => Object.keys(value).length <= count)
    }
    email() {
        return this.#check('email', {}, (value: string) => patterns.email!.test(value))
    }
    url() {
        return this.#check('url', {}, (value: string) => URL.canParse(value) && /^https?:$/.test(new URL(value).protocol))
    }
    uuid() {
        return this.#check('uuid', {}, (value: string) => patterns.uuid!.test(value))
    }
    ulid() {
        return this.#check('ulid', {}, (value: string) => patterns.ulid!.test(value))
    }
    ip() {
        return this.#check('ip', {}, (value: string) => isIp(value))
    }
    alpha() {
        return this.#check('alpha', {}, (value: string) => patterns.alpha!.test(value))
    }
    alphaNum() {
        return this.#check('alphaNum', {}, (value: string) => patterns.alphaNum!.test(value))
    }
    alphaDash() {
        return this.#check('alphaDash', {}, (value: string) => patterns.alphaDash!.test(value))
    }
    hexColor() {
        return this.#check('hexColor', {}, (value: string) => patterns.hexColor!.test(value))
    }
    regex(pattern: RegExp) {
        const anchored = new RegExp(pattern.source, pattern.flags.replace('g', ''))
        return this.#check('regex', {}, (value: string) => anchored.test(value))
    }
    startsWith(...prefixes: string[]) {
        return this.#check('startsWith', { values: prefixes.join(', ') }, (value: string) =>
            prefixes.some((prefix) => value.startsWith(prefix)),
        )
    }
    endsWith(...suffixes: string[]) {
        return this.#check('endsWith', { values: suffixes.join(', ') }, (value: string) =>
            suffixes.some((suffix) => value.endsWith(suffix)),
        )
    }
    in(...values: unknown[]) {
        return this.#check('in', {}, (value: unknown) => values.includes(value))
    }
    notIn(...values: unknown[]) {
        return this.#check('notIn', {}, (value: unknown) => !values.includes(value))
    }
    lowercase() {
        return this.#with({ transform: (value: string) => value.toLowerCase() })
    }
    uppercase() {
        return this.#with({ transform: (value: string) => value.toUpperCase() })
    }
    trim(enabled: boolean) {
        return this.#with({ trim: enabled })
    }
    timezone() {
        return this.#check('timezone', {}, (value: string) => {
            try {
                Temporal.Now.zonedDateTimeISO(value)
                return true
            } catch {
                return false
            }
        })
    }
    json() {
        return this.#check('json', {}, (value: string) => {
            try {
                JSON.parse(value)
                return true
            } catch {
                return false
            }
        })
    }
    confirmed() {
        return this.#check('confirmed', {}, (value: string | Password, context, path) => {
            const other = valueAt(context.root, `${path}Confirmation`)
            return (value instanceof Password ? value.expose() : value) === other
        })
    }
    same(field: string) {
        return this.#check('same', { other: attributeName(field) }, (value: unknown, context) => value === valueAt(context.root, field))
    }
    different(field: string) {
        return this.#check(
            'different',
            { other: attributeName(field) },
            (value: unknown, context) => value !== valueAt(context.root, field),
        )
    }
    integer() {
        return this.#check('integer', {}, (value: number) => Number.isInteger(value))
    }
    positive() {
        return this.#check('positive', {}, (value: number) => value > 0)
    }
    multipleOf(step: number) {
        return this.#check('multipleOf', { value: step }, (value: number) => Math.abs(value / step - Math.round(value / step)) < 1e-9)
    }
    digits(count: number) {
        return this.#check(
            'digits',
            { size: count },
            (value: number) => Number.isInteger(value) && String(Math.abs(value)).length === count,
        )
    }
    #field(name: string, test: (a: number, b: number) => boolean, field: string) {
        return this.#check(name, { other: attributeName(field) }, (value: number, context) => {
            const other = Number(valueAt(context.root, field))
            return Number.isFinite(other) && test(value, other)
        })
    }
    gt(field: string) {
        return this.#field('gt', (a, b) => a > b, field)
    }
    gte(field: string) {
        return this.#field('gte', (a, b) => a >= b, field)
    }
    lt(field: string) {
        return this.#field('lt', (a, b) => a < b, field)
    }
    lte(field: string) {
        return this.#field('lte', (a, b) => a <= b, field)
    }
    accepted() {
        return this.#check('accepted', {}, (value: boolean) => value === true)
    }
    declined() {
        return this.#check('declined', {}, (value: boolean) => value === false)
    }
    #moment(name: string, target: Comparable | string, test: (order: number) => boolean) {
        return this.#check(name, { date: String(target) }, (value: Comparable, context) => {
            let other: unknown = target
            if (typeof target === 'string') other = parseTemporal(this.state.kind, valueAt(context.root, target) ?? target)
            return other !== null && test(compare(value, other as Comparable))
        })
    }
    after(target: Comparable | string) {
        return this.#moment('after', target, (order) => order > 0)
    }
    afterOrEqual(target: Comparable | string) {
        return this.#moment('afterOrEqual', target, (order) => order >= 0)
    }
    before(target: Comparable | string) {
        return this.#moment('before', target, (order) => order < 0)
    }
    beforeOrEqual(target: Comparable | string) {
        return this.#moment('beforeOrEqual', target, (order) => order <= 0)
    }
    past() {
        return this.#check('past', {}, (value: Comparable, context) => compare(value, nowAs(this.state.kind, context)) < 0)
    }
    future() {
        return this.#check('future', {}, (value: Comparable, context) => compare(value, nowAs(this.state.kind, context)) > 0)
    }
    distinct() {
        return this.#check('distinct', {}, (value: unknown[]) => new Set(value.map((item) => JSON.stringify(item))).size === value.length)
    }
    maxSize(size: SizeInput) {
        const limit = typeof size === 'number' ? size : (parseSizeBytes(size) ?? 0)
        return this.#check('maxSize.file', { max: String(size) }, (value: UploadedFile) => value.size <= limit)
    }
    mimes(...types: string[]) {
        return this.#check('mimes', { values: types.join(', ') }, (value: UploadedFile) =>
            types.some((type) => (type.endsWith('/*') ? value.mimeType.startsWith(type.slice(0, -1)) : value.mimeType === type)),
        )
    }
    extensions(...extensions: string[]) {
        const allowed = extensions.map((extension) => extension.replace(/^\./, '').toLowerCase())
        return this.#check('extensions', { values: allowed.join(', ') }, (value: UploadedFile) => allowed.includes(value.extension))
    }
    image(options: { svg?: boolean } = {}) {
        const svg = options.svg === true
        return this.#check('image', {}, (value: UploadedFile) => value.isImage({ svg }))
    }
    unique(model: unknown, column: unknown, options: { ignore?: unknown; where?: unknown } = {}) {
        const presence = presenceOf(model, column, 'unique()')
        if (options === null || typeof options !== 'object' || (options.where !== undefined && typeof options.where !== 'function')) {
            throw new MimarError('E_INVALID_RULE', 'unique() takes its options third: { ignore: row, where: (query) => query.where(…) }.')
        }
        const constrain = options.where as ((query: never) => unknown) | undefined
        return this.#check(
            'unique',
            {},
            async (value: unknown) => !(await presence.exists(value, { ignore: options.ignore, constrain })),
            true,
        )
    }
    exists(model: unknown, column?: unknown, constrain?: unknown) {
        const presence = presenceOf(model, column, 'exists()')
        if (constrain !== undefined && typeof constrain !== 'function') {
            throw new MimarError('E_INVALID_RULE', 'exists() takes a function third, which narrows the query: (query) => query.where(…).')
        }
        const narrow = constrain as ((query: never) => unknown) | undefined
        return this.#check('exists', {}, (value: unknown) => presence.exists(value, { constrain: narrow }), true)
    }
    dimensions(limits: { minWidth?: number; maxWidth?: number; minHeight?: number; maxHeight?: number; width?: number; height?: number }) {
        return this.#check('dimensions', {}, (value: UploadedFile) => {
            const size = value.dimensions()
            if (size === null) return false
            const { width, height } = size
            return (
                (limits.minWidth === undefined || width >= limits.minWidth) &&
                (limits.maxWidth === undefined || width <= limits.maxWidth) &&
                (limits.minHeight === undefined || height >= limits.minHeight) &&
                (limits.maxHeight === undefined || height <= limits.maxHeight) &&
                (limits.width === undefined || width === limits.width) &&
                (limits.height === undefined || height === limits.height)
            )
        })
    }
    letters() {
        return this.#strength('letters.password', (value: Password) => /\p{L}/u.test(value.expose()))
    }
    mixedCase() {
        return this.#strength('mixedCase.password', (value: Password) => /\p{Lu}/u.test(value.expose()) && /\p{Ll}/u.test(value.expose()))
    }
    numbers() {
        return this.#strength('numbers.password', (value: Password) => /\p{N}/u.test(value.expose()))
    }
    symbols() {
        return this.#strength('symbols.password', (value: Password) => /[\p{Z}\p{S}\p{P}]/u.test(value.expose()))
    }

    get '~standard'(): StandardSchemaV1.Props<unknown, unknown> {
        return {
            version: 1,
            vendor: 'mimar',
            validate: async (value: unknown) => {
                const registry = currentRegistry()
                const context: Context = {
                    source: 'data',
                    root: value,
                    messages: registry?.catalogue() ?? english,
                    overrides: {},
                    now: () => Temporal.Now.instant(),
                    errors: new Map(),
                    stopOnFirstFailure: false,
                    registry,
                }
                const output = await this.run(value, '', context)
                if (context.errors.size === 0) return { value: output.value }
                return {
                    issues: [...context.errors].flatMap(([path, messages]) =>
                        messages.map((message) => ({ message, path: path === '' ? [] : path.split('.') })),
                    ),
                }
            },
        }
    }

    /** Validates one value. Errors go into the context; the result says whether the key belongs in the output. */
    async run(raw: unknown, path: string, context: Context): Promise<{ present: boolean; value: unknown }> {
        const defaults = this.state.passwordDefaults ? context.registry?.passwordDefaults() : null
        if (defaults) {
            // The defaults replace the built-in minimum of 8; the rule's other checks (confirmed, check, rule) still run.
            const policy = impl(defaults).state
            return new RuleImpl({
                ...this.state,
                passwordDefaults: false,
                checks: [...policy.checks, ...this.state.checks.filter((check) => check.name !== 'min.password')],
                messages: { ...policy.messages, ...this.state.messages },
            }).run(raw, path, context)
        }
        const state = this.state
        let value = raw
        if (typeof value === 'string' && state.kind !== 'password' && state.kind !== 'file') {
            if (state.trim) value = value.trim()
            if (value === '') value = null
        }
        const label = state.label ?? (path === '' ? 'value' : attributeName(path))
        const fail = (rule: string, params: Readonly<Record<string, unknown>> = {}) => {
            const general = rule.split('.')[0]!
            const template =
                state.messages[rule] ??
                state.messages[general] ??
                state.messages['*'] ??
                context.overrides[`${path}.${general}`] ??
                context.overrides[path] ??
                context.messages[rule] ??
                context.messages[general] ??
                rule
            const list = context.errors.get(path) ?? []
            list.push(fill(template, { attribute: label, ...params }))
            context.errors.set(path, list)
        }

        let required = state.required
        for (const condition of state.conditions) {
            if ('fields' in condition) {
                if (condition.kind === 'requiredWith') required ||= condition.fields.some((field) => !blank(valueAt(context.root, field)))
                else required ||= condition.fields.some((field) => blank(valueAt(context.root, field)))
            } else {
                const matches = String(valueAt(context.root, condition.field)) === String(condition.value)
                if (condition.kind === 'requiredIf' && matches) required = true
                if (condition.kind === 'requiredUnless' && !matches) required = true
                if (condition.kind === 'excludeIf' && matches) return { present: false, value: undefined }
                if (condition.kind === 'prohibitedIf' && matches && !blank(value)) {
                    fail('prohibited')
                    return { present: false, value: undefined }
                }
            }
        }

        if (raw === undefined && state.sometimes) return { present: false, value: undefined }
        if (value === undefined || value === null) {
            if (required) fail('required')
            return { present: true, value: null }
        }

        const parsed = this.#parse(value, path, context)
        if (parsed.error !== null) {
            fail(parsed.error)
            return { present: true, value: null }
        }
        let result = parsed.value
        if (state.kind === 'array' && state.item !== null) {
            const items: unknown[] = []
            for (const [index, item] of (result as unknown[]).entries())
                items.push((await state.item.run(item, path === '' ? String(index) : `${path}.${index}`, context)).value)
            result = items
        } else if (state.kind === 'record' && state.item !== null) {
            const entries: Record<string, unknown> = {}
            for (const [key, item] of Object.entries(result as object))
                entries[key] = (await state.item.run(item, path === '' ? key : `${path}.${key}`, context)).value
            result = entries
        } else if (state.kind === 'object' && state.shape !== null) {
            result = await runShape(state.shape, result, path, context)
        }
        if (typeof result === 'string' && state.transform !== null) result = state.transform(result)

        // The field's own checks first; then the queries, only when the field passed them, so a malformed value never
        // reaches the database and a failing field costs no query.
        const checks = state.checks.some((check) => check.database)
            ? [...state.checks.filter((check) => !check.database), ...state.checks.filter((check) => check.database)]
            : state.checks
        for (const check of checks) {
            if (context.stopOnFirstFailure && context.errors.size > 0) break
            if (check.database && context.errors.has(path)) break
            const outcome = await check.test(result as never, context, path)
            if (outcome === true || outcome === null) continue
            if (typeof outcome === 'string') {
                const list = context.errors.get(path) ?? []
                list.push(outcome)
                context.errors.set(path, list)
            } else fail(check.name, check.params)
        }
        return { present: true, value: result }
    }

    #parse(value: unknown, _path: string, context: Context): { value: unknown; error: string | null } {
        const state = this.state
        const fromText = context.source === 'form' || context.source === 'query'
        switch (state.kind) {
            case 'string':
                return typeof value === 'string' ? { value, error: null } : { value, error: 'string' }
            case 'password':
                return typeof value === 'string'
                    ? { value: new Password(value), error: null }
                    : value instanceof Password
                      ? { value, error: null }
                      : { value, error: 'string' }
            case 'number': {
                if (typeof value === 'number' && Number.isFinite(value)) return { value, error: null }
                if (fromText && typeof value === 'string' && /^-?\d+(\.\d+)?$/.test(value)) return { value: Number(value), error: null }
                return { value, error: 'number' }
            }
            case 'boolean': {
                if (typeof value === 'boolean') return { value, error: null }
                if (fromText && typeof value === 'string') {
                    const text = value.toLowerCase()
                    if (['true', '1', 'on', 'yes'].includes(text)) return { value: true, error: null }
                    if (['false', '0', 'off', 'no'].includes(text)) return { value: false, error: null }
                }
                return { value, error: 'boolean' }
            }
            case 'date':
            case 'instant':
            case 'time': {
                const parsed = parseTemporal(state.kind, value)
                return parsed === null ? { value, error: state.kind } : { value: parsed, error: null }
            }
            case 'enum':
                return state.values.includes(value) ? { value, error: null } : { value, error: 'enum' }
            case 'literal': {
                const literal = state.values[0]
                if (value === literal || (fromText && String(literal) === value)) return { value: literal, error: null }
                return { value, error: 'literal' }
            }
            case 'array':
                return Array.isArray(value) ? { value, error: null } : { value, error: 'array' }
            case 'object':
            case 'record':
                return value !== null && typeof value === 'object' && !Array.isArray(value)
                    ? { value, error: null }
                    : { value, error: 'object' }
            case 'json': {
                if (typeof value !== 'string') return { value, error: null }
                try {
                    return { value: JSON.parse(value), error: null }
                } catch {
                    return { value, error: 'json' }
                }
            }
            case 'file':
                return value instanceof UploadedFile ? { value, error: null } : { value, error: 'file' }
            default:
                return { value, error: null }
        }
    }
}

function parseTemporal(kind: Kind, value: unknown): Comparable | null {
    if (kind === 'date' && value instanceof Temporal.PlainDate) return value
    if (kind === 'instant' && value instanceof Temporal.Instant) return value
    if (kind === 'time' && value instanceof Temporal.PlainTime) return value
    if (typeof value !== 'string') return null
    try {
        if (kind === 'date') return /^\d{4}-\d{2}-\d{2}$/.test(value) ? Temporal.PlainDate.from(value, { overflow: 'reject' }) : null
        if (kind === 'instant') return Temporal.Instant.from(value)
        if (kind === 'time')
            return /^\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(value) ? Temporal.PlainTime.from(value, { overflow: 'reject' }) : null
    } catch {
        return null
    }
    return null
}

function nowAs(kind: Kind, context: Context): Comparable {
    const now = context.now()
    if (kind === 'instant') return now
    const zoned = now.toZonedDateTimeISO('UTC')
    return kind === 'date' ? zoned.toPlainDate() : zoned.toPlainTime()
}

/** Validates an object against a shape. Unknown keys are dropped; the output holds exactly the shape's keys. */
export async function runShape(
    shape: Readonly<Record<string, RuleImpl>>,
    data: unknown,
    path: string,
    context: Context,
): Promise<Record<string, unknown>> {
    const output: Record<string, unknown> = {}
    const source = data !== null && typeof data === 'object' ? (data as Record<string, unknown>) : {}
    for (const [key, rule] of Object.entries(shape)) {
        if (context.stopOnFirstFailure && context.errors.size > 0) break
        const result = await rule.run(Object.hasOwn(source, key) ? source[key] : undefined, path === '' ? key : `${path}.${key}`, context)
        if (result.present) output[key] = result.value
    }
    return output
}

/** The rule a provider registered under `name`, or an error that says why there is none. */
function registeredRule(name: string, context: Context) {
    const rule = context.registry?.findRule(name)
    if (rule !== undefined) return rule
    if (context.registry === null) {
        throw new MimarError(
            'E_UNKNOWN_RULE',
            `.rule('${name}') ran outside an application, where no provider registered rules. Validate inside a request, a command, a job or a test application's scope.`,
        )
    }
    const names = context.registry.ruleNames()
    throw new MimarError(
        'E_UNKNOWN_RULE',
        `.rule('${name}'): no provider registered a rule of that name. The provider that adds it calls app.validation().rule('${name}', …); list it in .withProviders([...]). ${names.length === 0 ? 'No rules are registered.' : `Registered rules: ${names.join(', ')}.`}`,
    )
}

function make<T>(kind: Kind, extra: Partial<State> = {}): T {
    // One implementation serves every kind; the interfaces decide which methods a kind offers and what it outputs.
    return new RuleImpl({ kind, ...extra }) as unknown as T
}

function impl(rule: AnyRule): RuleImpl {
    return rule as unknown as RuleImpl
}

/** The rule builders. */
export const v = Object.freeze({
    string: (): StringRule => make('string'),
    number: (): NumberRule => make('number'),
    boolean: (): BooleanRule => make('boolean'),
    date: (): TemporalRule<Temporal.PlainDate> => make('date'),
    instant: (): TemporalRule<Temporal.Instant> => make('instant'),
    time: (): TemporalRule<Temporal.PlainTime> => make('time'),
    enum: <const V extends readonly (string | number)[]>(values: V): Rule<V[number]> => make('enum', { values }),
    literal: <const V extends string | number | boolean>(value: V): Rule<V> => make('literal', { values: [value] }),
    array: <R extends AnyRule>(item: R): ArrayRule<RuleOutput<R>> => make('array', { item: impl(item) }),
    object: <S extends Shape>(shape: S): Rule<Output<S>> => make('object', { shape: shape as unknown as Record<string, RuleImpl> }),
    record: <R extends AnyRule>(item: R): RecordRule<RuleOutput<R>> => make('record', { item: impl(item) }),
    password: (): PasswordRule => {
        // At least 8 characters, until a provider sets the application's defaults or the rule sets its own strength.
        const state = make<RuleImpl>('password').min(8).state
        return new RuleImpl({ ...state, passwordDefaults: true }) as unknown as PasswordRule
    },
    json: <T = unknown>(): Rule<T> => make('json'),
    file: (): FileRule => make('file'),
    any: (): Rule<unknown> => make('any'),
})

export function isRule(value: unknown): value is AnyRule {
    return value instanceof RuleImpl
}

export { impl as ruleImplementation }
