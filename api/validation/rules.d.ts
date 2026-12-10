import { Password } from '../hash/index.ts';
import { UploadedFile } from '../http/index.ts';
import { type SizeInput, type Simplify } from '../support/index.ts';
import type { AnyModel, ColumnName, Query } from '../model/index.ts';
import { type Messages } from './messages.ts';
import { type UniqueOptions } from './presence.ts';
import { type CustomRuleName, type CustomRules, type ValidationRegistry } from './registry.ts';
import type { StandardSchemaV1 } from './standard.ts';
declare const outputType: unique symbol;
/** A message for one rule, or messages by rule name: `.message('Pick a title.')`, `.message({ max: 'Too long.' })`. */
export type RuleMessage = string | Readonly<Record<string, string>>;
/** The names of the rules providers added (`CustomRules`) that check a value of type `T`. */
export type CustomRuleFor<T> = {
    [N in CustomRuleName]: [T] extends [CustomRules[N]] ? N : never;
}[CustomRuleName];
/**
 * A rule. `T` is the value once present; `R` whether blank input fails instead of becoming null; `S` whether the key
 * may be left out of the request entirely.
 */
export interface Rule<T, R extends boolean = false, S extends boolean = false> extends StandardSchemaV1<unknown, R extends true ? T : T | null> {
    readonly [outputType]?: [T, R, S];
    /** Blank or missing input fails, instead of becoming null. */
    required(): Rule<T, true, S>;
    /** The key may be absent (for PATCH: absent means "leave it", null means "clear it"). */
    sometimes(): Rule<T, R, true>;
    /** A custom rule: return a message to fail. May be async. */
    check(rule: (value: T) => string | undefined | void | Promise<string | undefined | void>): this;
    /**
     * A rule a provider registered by name with `app.validation().rule()`: `v.string().rule('vatNumber')`. It fails with
     * the message registered for its name, which `.message({ vatNumber: … })` and the input's `messages()` can change.
     */
    rule(name: CustomRuleFor<T>): this;
    message(message: RuleMessage): this;
    /** The name used in messages, instead of the key in words. */
    label(text: string): this;
    requiredIf(field: string, value: unknown): this;
    requiredUnless(field: string, value: unknown): this;
    requiredWith(...fields: string[]): this;
    requiredWithout(...fields: string[]): this;
    prohibitedIf(field: string, value: unknown): this;
    excludeIf(field: string, value: unknown): this;
}
export type AnyRule = Rule<unknown, boolean, boolean>;
export interface StringRule<R extends boolean = false, S extends boolean = false> extends Rule<string, R, S> {
    required(): StringRule<true, S>;
    sometimes(): StringRule<R, true>;
    min(length: number): this;
    max(length: number): this;
    length(length: number): this;
    email(): this;
    url(): this;
    uuid(): this;
    ulid(): this;
    ip(): this;
    alpha(): this;
    alphaNum(): this;
    alphaDash(): this;
    regex(pattern: RegExp): this;
    startsWith(...prefixes: string[]): this;
    endsWith(...suffixes: string[]): this;
    in(...values: string[]): this;
    notIn(...values: string[]): this;
    /** Lowercases the value (an email address, a username). */
    lowercase(): this;
    uppercase(): this;
    /** Strings are trimmed unless this is `trim(false)`. */
    trim(enabled: boolean): this;
    /** Must equal the `<field>Confirmation` field. */
    confirmed(): this;
    same(field: string): this;
    different(field: string): this;
    timezone(): this;
    hexColor(): this;
    json(): this;
    /** No row of the model holds the value: `.unique(User, 'email')`, `.unique(User, 'email', { ignore: user })`. */
    unique<M extends AnyModel>(model: M, column: ColumnName<M>, options?: UniqueOptions<M>): this;
    /** A row of the model holds the value in `column` (default: the primary key), among the rows `constrain` leaves. */
    exists<M extends AnyModel>(model: M, column?: ColumnName<M>, constrain?: (query: Query<M>) => Query<M>): this;
}
export interface NumberRule<R extends boolean = false, S extends boolean = false> extends Rule<number, R, S> {
    required(): NumberRule<true, S>;
    sometimes(): NumberRule<R, true>;
    min(value: number): this;
    max(value: number): this;
    between(min: number, max: number): this;
    integer(): this;
    positive(): this;
    multipleOf(value: number): this;
    gt(field: string): this;
    gte(field: string): this;
    lt(field: string): this;
    lte(field: string): this;
    digits(count: number): this;
    in(...values: number[]): this;
    /** No row of the model holds the value: `.unique(Team, 'number')`. */
    unique<M extends AnyModel>(model: M, column: ColumnName<M>, options?: UniqueOptions<M>): this;
    /** A row of the model holds the value in `column` (default: the primary key): `v.number().exists(Category)`. */
    exists<M extends AnyModel>(model: M, column?: ColumnName<M>, constrain?: (query: Query<M>) => Query<M>): this;
}
export interface BooleanRule<R extends boolean = false, S extends boolean = false> extends Rule<boolean, R, S> {
    required(): BooleanRule<true, S>;
    sometimes(): BooleanRule<R, true>;
    /** Must be true (terms of service). */
    accepted(): this;
    declined(): this;
}
type Comparable = Temporal.PlainDate | Temporal.Instant | Temporal.PlainTime;
export interface TemporalRule<T extends Comparable, R extends boolean = false, S extends boolean = false> extends Rule<T, R, S> {
    required(): TemporalRule<T, true, S>;
    sometimes(): TemporalRule<T, R, true>;
    /** After a value, or after another field: `.after('startsOn')`. */
    after(value: T | string): this;
    afterOrEqual(value: T | string): this;
    before(value: T | string): this;
    beforeOrEqual(value: T | string): this;
    past(): this;
    future(): this;
}
export interface ArrayRule<T, R extends boolean = false, S extends boolean = false> extends Rule<T[], R, S> {
    required(): ArrayRule<T, true, S>;
    sometimes(): ArrayRule<T, R, true>;
    min(count: number): this;
    max(count: number): this;
    length(count: number): this;
    distinct(): this;
}
export interface RecordRule<T, R extends boolean = false, S extends boolean = false> extends Rule<Record<string, T>, R, S> {
    required(): RecordRule<T, true, S>;
    sometimes(): RecordRule<T, R, true>;
    maxKeys(count: number): this;
}
export interface PasswordRule<R extends boolean = false, S extends boolean = false> extends Rule<Password, R, S> {
    required(): PasswordRule<true, S>;
    sometimes(): PasswordRule<R, true>;
    min(length: number): this;
    letters(): this;
    mixedCase(): this;
    numbers(): this;
    symbols(): this;
    confirmed(): this;
}
export interface FileRule<R extends boolean = false, S extends boolean = false> extends Rule<UploadedFile, R, S> {
    required(): FileRule<true, S>;
    sometimes(): FileRule<R, true>;
    /** The largest file: `'2mb'`. */
    maxSize(size: SizeInput): this;
    /** Allowed detected types: `'image/png'`, `'application/pdf'`, or `'image/*'`. */
    mimes(...types: string[]): this;
    /** Allowed extensions of the detected type (never the client's file name). */
    extensions(...extensions: string[]): this;
    /**
     * An image that cannot run script: JPEG, PNG, GIF, WebP, AVIF, HEIC or HEIF, BMP or ICO. `{ svg: true }` takes SVG
     * too, a document that runs script when opened on its own: serve such files from another domain, or as downloads.
     */
    image(options?: {
        svg?: boolean;
    }): this;
    dimensions(limits: {
        minWidth?: number;
        maxWidth?: number;
        minHeight?: number;
        maxHeight?: number;
        width?: number;
        height?: number;
    }): this;
}
export type Shape = Readonly<Record<string, AnyRule>>;
export type RuleOutput<R> = R extends Rule<infer T, infer Required, boolean> ? (Required extends true ? T : T | null) : never;
type SometimesKeys<S extends Shape> = {
    [K in keyof S]: S[K] extends Rule<unknown, boolean, true> ? K : never;
}[keyof S];
/** The validated value of a shape: exactly its keys, typed by their rules. */
export type Output<S extends Shape> = Simplify<{
    -readonly [K in Exclude<keyof S, SometimesKeys<S>>]: RuleOutput<S[K]>;
} & {
    -readonly [K in SometimesKeys<S>]?: RuleOutput<S[K]>;
}>;
type Kind = 'string' | 'number' | 'boolean' | 'date' | 'instant' | 'time' | 'enum' | 'literal' | 'array' | 'object' | 'record' | 'password' | 'json' | 'file' | 'any';
/** Where input came from: forms and query strings are coerced from text; JSON and data are taken as they are. */
export type Source = 'form' | 'query' | 'json' | 'data';
export interface Context {
    readonly source: Source;
    /** The whole input, for rules that compare fields. */
    readonly root: unknown;
    readonly messages: Messages;
    /** Input-level messages: `field.rule` or `field`. */
    readonly overrides: Readonly<Record<string, string>>;
    readonly now: () => Temporal.Instant;
    readonly errors: Map<string, string[]>;
    readonly stopOnFirstFailure: boolean;
    /** What the application's providers registered: rules by name, the password defaults. Null outside an application. */
    readonly registry: ValidationRegistry | null;
}
type Verdict = string | null | Promise<string | null>;
interface Check {
    readonly name: string;
    readonly params: Readonly<Record<string, unknown>>;
    readonly test: (value: never, context: Context, path: string) => boolean | Verdict | Promise<boolean>;
    /** A query: runs after the field's other checks, and only when they passed. */
    readonly database: boolean;
}
type Condition = {
    readonly kind: 'requiredIf' | 'requiredUnless' | 'prohibitedIf' | 'excludeIf';
    readonly field: string;
    readonly value: unknown;
} | {
    readonly kind: 'requiredWith' | 'requiredWithout';
    readonly fields: readonly string[];
};
interface State {
    readonly kind: Kind;
    readonly required: boolean;
    readonly sometimes: boolean;
    readonly checks: readonly Check[];
    readonly conditions: readonly Condition[];
    readonly messages: Readonly<Record<string, string>>;
    readonly label: string | null;
    readonly trim: boolean;
    readonly transform: ((value: string) => string) | null;
    readonly values: readonly unknown[];
    readonly item: RuleImpl | null;
    readonly shape: Readonly<Record<string, RuleImpl>> | null;
    /** A password rule that checks the application's password defaults: `v.password()` until a strength method is called. */
    readonly passwordDefaults: boolean;
}
/** Reads a dotted path (`meta.canonical`, `tags.0`) from plain data. */
export declare function valueAt(data: unknown, path: string): unknown;
export declare class RuleImpl {
    #private;
    readonly state: State;
    constructor(state: Partial<State> & {
        kind: Kind;
    });
    required(): this;
    sometimes(): this;
    check(rule: (value: never) => string | undefined | void | Promise<string | undefined | void>): this;
    rule(name: string): this;
    message(message: RuleMessage): this;
    label(text: string): this;
    requiredIf(field: string, value: unknown): this;
    requiredUnless(field: string, value: unknown): this;
    requiredWith(...fields: string[]): this;
    requiredWithout(...fields: string[]): this;
    prohibitedIf(field: string, value: unknown): this;
    excludeIf(field: string, value: unknown): this;
    min(limit: number): this;
    max(limit: number): this;
    length(size: number): this;
    between(min: number, max: number): this;
    maxKeys(count: number): this;
    email(): this;
    url(): this;
    uuid(): this;
    ulid(): this;
    ip(): this;
    alpha(): this;
    alphaNum(): this;
    alphaDash(): this;
    hexColor(): this;
    regex(pattern: RegExp): this;
    startsWith(...prefixes: string[]): this;
    endsWith(...suffixes: string[]): this;
    in(...values: unknown[]): this;
    notIn(...values: unknown[]): this;
    lowercase(): this;
    uppercase(): this;
    trim(enabled: boolean): this;
    timezone(): this;
    json(): this;
    confirmed(): this;
    same(field: string): this;
    different(field: string): this;
    integer(): this;
    positive(): this;
    multipleOf(step: number): this;
    digits(count: number): this;
    gt(field: string): this;
    gte(field: string): this;
    lt(field: string): this;
    lte(field: string): this;
    accepted(): this;
    declined(): this;
    after(target: Comparable | string): this;
    afterOrEqual(target: Comparable | string): this;
    before(target: Comparable | string): this;
    beforeOrEqual(target: Comparable | string): this;
    past(): this;
    future(): this;
    distinct(): this;
    maxSize(size: SizeInput): this;
    mimes(...types: string[]): this;
    extensions(...extensions: string[]): this;
    image(options?: {
        svg?: boolean;
    }): this;
    unique(model: unknown, column: unknown, options?: {
        ignore?: unknown;
        where?: unknown;
    }): this;
    exists(model: unknown, column?: unknown, constrain?: unknown): this;
    dimensions(limits: {
        minWidth?: number;
        maxWidth?: number;
        minHeight?: number;
        maxHeight?: number;
        width?: number;
        height?: number;
    }): this;
    letters(): this;
    mixedCase(): this;
    numbers(): this;
    symbols(): this;
    get '~standard'(): StandardSchemaV1.Props<unknown, unknown>;
    /** Validates one value. Errors go into the context; the result says whether the key belongs in the output. */
    run(raw: unknown, path: string, context: Context): Promise<{
        present: boolean;
        value: unknown;
    }>;
}
/** Validates an object against a shape. Unknown keys are dropped; the output holds exactly the shape's keys. */
export declare function runShape(shape: Readonly<Record<string, RuleImpl>>, data: unknown, path: string, context: Context): Promise<Record<string, unknown>>;
declare function impl(rule: AnyRule): RuleImpl;
/** The rule builders. */
export declare const v: Readonly<{
    string: () => StringRule;
    number: () => NumberRule;
    boolean: () => BooleanRule;
    date: () => TemporalRule<Temporal.PlainDate>;
    instant: () => TemporalRule<Temporal.Instant>;
    time: () => TemporalRule<Temporal.PlainTime>;
    enum: <const V extends readonly (string | number)[]>(values: V) => Rule<V[number]>;
    literal: <const V extends string | number | boolean>(value: V) => Rule<V>;
    array: <R extends AnyRule>(item: R) => ArrayRule<RuleOutput<R>>;
    object: <S extends Shape>(shape: S) => Rule<Output<S>>;
    record: <R extends AnyRule>(item: R) => RecordRule<RuleOutput<R>>;
    password: () => PasswordRule;
    json: <T = unknown>() => Rule<T>;
    file: () => FileRule;
    any: () => Rule<unknown>;
}>;
export declare function isRule(value: unknown): value is AnyRule;
export { impl as ruleImplementation };
