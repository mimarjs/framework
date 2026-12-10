// Inputs: the fields a request may carry, their rules, and who may send it. A handler reads input only by validating one.
import { HttpError, MimarError } from '../errors/index.ts'
import { back, HttpRequest, type HttpResponse, json, noContent, validateWith, type Validates } from '../http/index.ts'
import { currentScope, currentUser } from '../scope/index.ts'
import { english, fill, type Messages } from './messages.ts'
import { currentRegistry } from './registry.ts'
import { type AnyRule, type Context, type Output, RuleImpl, runShape, type Shape, type Source } from './rules.ts'
import { isStandardSchema, type StandardSchemaV1 } from './standard.ts'

/** The outcome of an authorization check that says more than yes or no. */
export interface Denial {
    readonly allowed: false
    readonly message?: string
    /** 404 hides that the record exists from someone who may not see it. */
    readonly status?: 403 | 404
}

/** What an authorizer returns: yes, no, or a decision (`allow()`, `deny(message)`, `denyAsNotFound()` from mimarjs/auth). */
export type Authorization = boolean | Denial | { readonly allowed: true }

/**
 * Says who may send an input: `anyone`, `authenticated`, or a check that may use a policy,
 * `.authorize(() => can(PostPolicy.create))`.
 */
export type Authorizer<T> = (request: HttpRequest<unknown>, values: T) => Authorization | Promise<Authorization>

/** Anyone may send this input: a sign-up form, a contact form. */
export const anyone: Authorizer<unknown> = () => true

/** Only a signed-in user may send this input. */
export const authenticated: Authorizer<unknown> = () => currentUser() !== null

/** Thrown when input does not pass its rules. Renders as 422 JSON, or a redirect back with the errors for forms. */
export class ValidationError extends MimarError {
    readonly errors: Readonly<Record<string, readonly string[]>>
    readonly bag: string
    /** Fields whose input is never flashed back to the form (password rules). */
    readonly sensitive: readonly string[]

    constructor(
        errors: Readonly<Record<string, readonly string[]>>,
        bag = 'default',
        options: { messages?: Messages; sensitive?: readonly string[] } = {},
    ) {
        const messages = options.messages ?? currentRegistry()?.catalogue() ?? english
        const entries = Object.values(errors)
        const first = entries[0]?.[0] ?? 'The given data was invalid.'
        const others = entries.reduce((count, list) => count + list.length, 0) - 1
        const message =
            others <= 0
                ? first
                : fill(others === 1 ? (messages.summary ?? '') : (messages.summaryPlural ?? ''), { message: first, count: others })
        super('E_VALIDATION', message, { status: 422 })
        this.errors = Object.freeze({ ...errors })
        this.bag = bag
        this.sensitive = Object.freeze([...(options.sensitive ?? [])])
    }

    /** A failure raised by hand: `throw ValidationError.withMessages({ email: 'These credentials do not match our records.' })`. */
    static withMessages(messages: Readonly<Record<string, string | readonly string[]>>, bag = 'default'): ValidationError {
        return new ValidationError(
            Object.fromEntries(Object.entries(messages).map(([field, list]) => [field, typeof list === 'string' ? [list] : [...list]])),
            bag,
        )
    }

    /** JSON clients get Laravel's 422 shape; browser forms are sent back to the form, with the errors flashed. */
    render(request: HttpRequest<unknown>): HttpResponse {
        if (request.header('precognition') === 'true') {
            return json({ message: this.message, errors: this.errors }, 422).withHeaders({ precognition: 'true', vary: 'Precognition' })
        }
        if (request.expectsJson() || request.route?.group === 'api' || !request.accepts('text/html')) {
            return json({ message: this.message, errors: this.errors }, 422)
        }
        return back().withErrors(this.errors, this.bag).withInput(this.sensitive)
    }
}

/** Thrown by `request.validate()` when a Precognition request passed: answers 204 before the handler does anything. */
export class PrecognitionSuccess extends MimarError {
    constructor() {
        super('E_PRECOGNITION_SUCCESS', 'The Precognition request passed validation.', { status: 204 })
    }

    render(): HttpResponse {
        return noContent().withHeaders({ precognition: 'true', 'precognition-success': 'true', vary: 'Precognition' })
    }
}

interface InputOptions {
    readonly refinements: readonly ((values: never) => Record<string, string> | void | Promise<Record<string, string> | void>)[]
    readonly messages: Readonly<Record<string, string>>
    readonly bag: string
    readonly stopOnFirstFailure: boolean
}

const defaults: InputOptions = Object.freeze({ refinements: [], messages: {}, bag: 'default', stopOnFirstFailure: false })

/** An input without authorization: it cannot be validated until `.authorize(...)` says who may send it. */
export interface Input<T> {
    authorize(authorizer: Authorizer<T>): AuthorizedInput<T>
    /** A check across fields: return field → message to fail. */
    refine(check: (values: T) => Record<string, string> | void | Promise<Record<string, string> | void>): Input<T>
    /** Messages by `field.rule` or by `field`. */
    messages(messages: Readonly<Record<string, string>>): Input<T>
    /** Names the error bag, for pages with several forms. */
    errorBag(name: string): Input<T>
    stopOnFirstFailure(): Input<T>
}

/** An input that says who may send it. Only this can be passed to `request.validate()`. */
export interface AuthorizedInput<T> extends Validates<T>, StandardSchemaV1<unknown, T> {
    /** Validates data that did not come from a request. */
    validate(data: unknown, source?: Source): Promise<T>
}

type Schema = Readonly<Record<string, RuleImpl>> | StandardSchemaV1

async function runSchema(
    schema: Schema,
    data: unknown,
    source: Source,
    options: InputOptions,
): Promise<{ value: unknown; errors: Map<string, string[]> }> {
    const registry = currentRegistry()
    const context: Context = {
        source,
        root: data,
        messages: registry?.catalogue() ?? english,
        overrides: options.messages,
        now: () => currentScope()?.app.clock.now() ?? Temporal.Now.instant(),
        errors: new Map(),
        stopOnFirstFailure: options.stopOnFirstFailure,
        registry,
    }
    if (isStandardSchema(schema)) {
        const result = await schema['~standard'].validate(data)
        if (result.issues === undefined) return { value: result.value, errors: context.errors }
        for (const issue of result.issues) {
            const path = (issue.path ?? []).map((segment) => String(typeof segment === 'object' ? segment.key : segment)).join('.')
            context.errors.set(path, [...(context.errors.get(path) ?? []), issue.message])
        }
        return { value: undefined, errors: context.errors }
    }
    const value = await runShape(schema as Record<string, RuleImpl>, data, '', context)
    return { value, errors: context.errors }
}

class InputImpl<T> implements Input<T> {
    readonly #schema: Schema
    readonly #options: InputOptions

    constructor(schema: Schema, options: InputOptions) {
        this.#schema = schema
        this.#options = options
    }

    authorize(authorizer: Authorizer<T>): AuthorizedInput<T> {
        return new AuthorizedInputImpl<T>(this.#schema, this.#options, authorizer)
    }
    refine(check: (values: T) => Record<string, string> | void | Promise<Record<string, string> | void>): Input<T> {
        return new InputImpl<T>(this.#schema, { ...this.#options, refinements: [...this.#options.refinements, check as never] })
    }
    messages(messages: Readonly<Record<string, string>>): Input<T> {
        return new InputImpl<T>(this.#schema, { ...this.#options, messages: { ...this.#options.messages, ...messages } })
    }
    errorBag(name: string): Input<T> {
        return new InputImpl<T>(this.#schema, { ...this.#options, bag: name })
    }
    stopOnFirstFailure(): Input<T> {
        return new InputImpl<T>(this.#schema, { ...this.#options, stopOnFirstFailure: true })
    }
}

class AuthorizedInputImpl<T> implements AuthorizedInput<T> {
    readonly #schema: Schema
    readonly #options: InputOptions
    readonly #authorizer: Authorizer<T>

    constructor(schema: Schema, options: InputOptions, authorizer: Authorizer<T>) {
        if (typeof authorizer !== 'function') {
            throw new MimarError(
                'E_INVALID_AUTHORIZER',
                '.authorize() needs a function, or anyone or authenticated from mimarjs/validation.',
            )
        }
        this.#schema = schema
        this.#options = options
        this.#authorizer = authorizer
    }

    async [validateWith](request: HttpRequest<unknown>): Promise<T> {
        const { data, source } = await HttpRequest.parsedBody(request)
        // Authorization comes first, so a sender who may not send learns nothing about which fields are valid.
        const decision: unknown = await this.#authorizer(request, data as T)
        const object =
            typeof decision === 'object' && decision !== null
                ? (decision as { readonly allowed?: unknown; readonly message?: string; readonly status?: 403 | 404 })
                : null
        if (decision !== true && object?.allowed !== true) {
            if (decision !== false && object?.allowed !== false) {
                throw new MimarError(
                    'E_INVALID_AUTHORIZER',
                    `An input's authorizer returned ${decision === undefined ? 'nothing' : typeof decision}. It returns true, false or a decision: .authorize(() => can(PostPolicy.create)).`,
                )
            }
            // A 404 denial answers as a plain 404, so the response does not confirm the record exists.
            if (object?.status === 404) throw new HttpError(404)
            throw new HttpError(object?.status ?? 403, object?.message ?? (currentRegistry()?.catalogue() ?? english).unauthorized)
        }
        if (request.header('precognition') !== 'true') return this.#check(data, source)
        // Precognition: validate, answer, and never run the rest of the handler.
        const only = (request.header('precognition-validate-only') ?? '')
            .split(',')
            .map((field) => field.trim())
            .filter(Boolean)
        try {
            await this.#check(data, source)
        } catch (error) {
            if (!(error instanceof ValidationError) || only.length === 0) throw error
            const errors = Object.entries(error.errors).filter(([field]) =>
                only.some((wanted) => field === wanted || field.startsWith(`${wanted}.`)),
            )
            if (errors.length > 0) throw new ValidationError(Object.fromEntries(errors), error.bag, { sensitive: error.sensitive })
        }
        throw new PrecognitionSuccess()
    }

    validate(data: unknown, source: Source = 'data'): Promise<T> {
        return this.#check(data, source)
    }

    async #check(data: unknown, source: Source): Promise<T> {
        const { value, errors } = await runSchema(this.#schema, data, source, this.#options)
        if (errors.size === 0) {
            for (const refine of this.#options.refinements) {
                const failures = await refine(value as never)
                for (const [field, message] of Object.entries(failures ?? {})) errors.set(field, [...(errors.get(field) ?? []), message])
            }
        }
        if (errors.size > 0)
            throw new ValidationError(Object.fromEntries(errors), this.#options.bag, { sensitive: sensitiveFields(this.#schema) })
        return value as T
    }

    get '~standard'(): StandardSchemaV1.Props<unknown, T> {
        return {
            version: 1,
            vendor: 'mimar',
            validate: async (data: unknown) => {
                try {
                    return { value: await this.#check(data, 'data') }
                } catch (error) {
                    if (!(error instanceof ValidationError)) throw error
                    return {
                        issues: Object.entries(error.errors).flatMap(([path, messages]) =>
                            messages.map((message) => ({ message, path: path === '' ? [] : path.split('.') })),
                        ),
                    }
                }
            },
        }
    }
}

/** The fields of a shape whose rule is a password: their input is never flashed. */
function sensitiveFields(schema: Schema): string[] {
    if (isStandardSchema(schema) && !(schema instanceof RuleImpl)) return []
    return Object.entries(schema as Record<string, RuleImpl>)
        .filter(([, rule]) => rule.state.kind === 'password')
        .map(([field]) => field)
}

type ColumnsOf<M> = M extends { readonly columns: infer C } ? C : never
type RulesFor<C> = { [K in keyof C]?: AnyRule }

/** An input from a shape of rules. */
export function input<S extends Shape>(shape: S): Input<Output<S>>
/** An input tied to a model's columns: a key that is not a column does not compile. */
export function input<M extends { readonly columns: object }, S extends Shape & RulesFor<ColumnsOf<M>>>(
    options: { fills: M },
    shape: S & Record<Exclude<keyof S, keyof ColumnsOf<M>>, never>,
): Input<Output<S>>
/** An input from any Standard Schema: a Zod, Valibot or ArkType schema. */
export function input<T>(schema: StandardSchemaV1<unknown, T>): Input<T>
export function input(first: unknown, second?: unknown): Input<unknown> {
    const shape = second ?? first
    if (isStandardSchema(shape) && !(shape instanceof RuleImpl)) return new InputImpl(shape, defaults)
    if (shape === null || typeof shape !== 'object') {
        throw new MimarError('E_INVALID_INPUT', 'input() takes an object of rules: input({ title: v.string().required() }).')
    }
    for (const [key, rule] of Object.entries(shape)) {
        if (!(rule instanceof RuleImpl))
            throw new MimarError(
                'E_INVALID_INPUT',
                `The field \`${key}\` of the input is not a rule. Use the v builders: v.string(), v.number(), …`,
            )
    }
    return new InputImpl(shape as Record<string, RuleImpl>, defaults)
}

/** Validates data that did not come from a request: returns the output or throws ValidationError. */
export async function validate<S extends Shape>(shape: S, data: unknown): Promise<Output<S>> {
    return input(shape).authorize(anyone).validate(data)
}

/**
 * Validates a query string. Reading is authorized by the route, so there is no authorization step. An invalid optional
 * field becomes null, so a mangled link still loads; an invalid required one is a 400.
 */
export async function validateQuery<S extends Shape>(shape: S, query: URLSearchParams): Promise<Output<S>> {
    const data: Record<string, unknown> = {}
    for (const key of new Set(query.keys())) {
        const values = query.getAll(key)
        if (key.endsWith('[]')) data[key.slice(0, -2)] = values
        else data[key] = values.length > 1 ? values : values[0]
    }
    const { value, errors } = await runSchema(shape as unknown as Record<string, RuleImpl>, data, 'query', defaults)
    if (errors.size === 0) return value as Output<S>
    const output = { ...(value as Record<string, unknown>) }
    for (const field of errors.keys()) {
        const key = field.split('.')[0]!
        if ((shape[key] as unknown as RuleImpl).state.required)
            throw new HttpError(400, [...errors.values()][0]?.[0] ?? 'The query string is invalid.')
        output[key] = null
    }
    return output as Output<S>
}

export function isInput(value: unknown): boolean {
    return value instanceof InputImpl || value instanceof AuthorizedInputImpl
}

/** Whether `value` is an input that does not say who may send it yet: no `.authorize(...)`. Checked at boot. */
export function isUnauthorizedInput(value: unknown): boolean {
    return value instanceof InputImpl
}
