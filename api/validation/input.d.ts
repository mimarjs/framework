import { MimarError } from '../errors/index.ts';
import { HttpRequest, type HttpResponse, type Validates } from '../http/index.ts';
import { type Messages } from './messages.ts';
import { type AnyRule, type Output, type Shape, type Source } from './rules.ts';
import { type StandardSchemaV1 } from './standard.ts';
/** The outcome of an authorization check that says more than yes or no. */
export interface Denial {
    readonly allowed: false;
    readonly message?: string;
    /** 404 hides that the record exists from someone who may not see it. */
    readonly status?: 403 | 404;
}
/** What an authorizer returns: yes, no, or a decision (`allow()`, `deny(message)`, `denyAsNotFound()` from mimarjs/auth). */
export type Authorization = boolean | Denial | {
    readonly allowed: true;
};
/**
 * Says who may send an input: `anyone`, `authenticated`, or a check that may use a policy,
 * `.authorize(() => can(PostPolicy.create))`.
 */
export type Authorizer<T> = (request: HttpRequest<unknown>, values: T) => Authorization | Promise<Authorization>;
/** Anyone may send this input: a sign-up form, a contact form. */
export declare const anyone: Authorizer<unknown>;
/** Only a signed-in user may send this input. */
export declare const authenticated: Authorizer<unknown>;
/** Thrown when input does not pass its rules. Renders as 422 JSON, or a redirect back with the errors for forms. */
export declare class ValidationError extends MimarError {
    readonly errors: Readonly<Record<string, readonly string[]>>;
    readonly bag: string;
    /** Fields whose input is never flashed back to the form (password rules). */
    readonly sensitive: readonly string[];
    constructor(errors: Readonly<Record<string, readonly string[]>>, bag?: string, options?: {
        messages?: Messages;
        sensitive?: readonly string[];
    });
    /** A failure raised by hand: `throw ValidationError.withMessages({ email: 'These credentials do not match our records.' })`. */
    static withMessages(messages: Readonly<Record<string, string | readonly string[]>>, bag?: string): ValidationError;
    /** JSON clients get Laravel's 422 shape; browser forms are sent back to the form, with the errors flashed. */
    render(request: HttpRequest<unknown>): HttpResponse;
}
/** Thrown by `request.validate()` when a Precognition request passed: answers 204 before the handler does anything. */
export declare class PrecognitionSuccess extends MimarError {
    constructor();
    render(): HttpResponse;
}
/** An input without authorization: it cannot be validated until `.authorize(...)` says who may send it. */
export interface Input<T> {
    authorize(authorizer: Authorizer<T>): AuthorizedInput<T>;
    /** A check across fields: return field → message to fail. */
    refine(check: (values: T) => Record<string, string> | void | Promise<Record<string, string> | void>): Input<T>;
    /** Messages by `field.rule` or by `field`. */
    messages(messages: Readonly<Record<string, string>>): Input<T>;
    /** Names the error bag, for pages with several forms. */
    errorBag(name: string): Input<T>;
    stopOnFirstFailure(): Input<T>;
}
/** An input that says who may send it. Only this can be passed to `request.validate()`. */
export interface AuthorizedInput<T> extends Validates<T>, StandardSchemaV1<unknown, T> {
    /** Validates data that did not come from a request. */
    validate(data: unknown, source?: Source): Promise<T>;
}
type ColumnsOf<M> = M extends {
    readonly columns: infer C;
} ? C : never;
type RulesFor<C> = {
    [K in keyof C]?: AnyRule;
};
/** An input from a shape of rules. */
export declare function input<S extends Shape>(shape: S): Input<Output<S>>;
/** An input tied to a model's columns: a key that is not a column does not compile. */
export declare function input<M extends {
    readonly columns: object;
}, S extends Shape & RulesFor<ColumnsOf<M>>>(options: {
    fills: M;
}, shape: S & Record<Exclude<keyof S, keyof ColumnsOf<M>>, never>): Input<Output<S>>;
/** An input from any Standard Schema: a Zod, Valibot or ArkType schema. */
export declare function input<T>(schema: StandardSchemaV1<unknown, T>): Input<T>;
/** Validates data that did not come from a request: returns the output or throws ValidationError. */
export declare function validate<S extends Shape>(shape: S, data: unknown): Promise<Output<S>>;
/**
 * Validates a query string. Reading is authorized by the route, so there is no authorization step. An invalid optional
 * field becomes null, so a mangled link still loads; an invalid required one is a 400.
 */
export declare function validateQuery<S extends Shape>(shape: S, query: URLSearchParams): Promise<Output<S>>;
export declare function isInput(value: unknown): boolean;
/** Whether `value` is an input that does not say who may send it yet: no `.authorize(...)`. Checked at boot. */
export declare function isUnauthorizedInput(value: unknown): boolean;
export {};
