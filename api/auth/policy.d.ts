import type { AuthUser } from './auth.ts';
/** The outcome of an ability that says more than yes or no: a message, or a 404 that hides that the record exists. */
export interface Decision {
    readonly allowed: boolean;
    readonly message?: string;
    readonly status?: 403 | 404;
}
/** What an ability returns. */
export type Verdict = boolean | Decision;
/** An ability: the signed-in user, then the records it is about. */
export type Ability = (user: any, ...subjects: any[]) => Verdict | Promise<Verdict>;
declare const guests: unique symbol;
/** The mark `allowGuests(...)` puts on an ability. */
export interface AllowsGuests {
    readonly [guests]: true;
}
/** An ability that also runs when nobody is signed in: its user is `null` then. */
export type GuestAbility<U, A extends unknown[]> = ((user: U | null, ...subjects: A) => Verdict | Promise<Verdict>) & AllowsGuests;
/** The subjects an ability takes after the user. */
export type Subjects<F> = F extends (user: any, ...subjects: infer A) => any ? A : never;
/** An ability whose user may be `null` but that is not wrapped would never see a guest: the call site says so. */
export type GuestsMustBeWrapped<F> = F extends AllowsGuests ? unknown : F extends (user: infer U, ...subjects: any[]) => any ? null extends U ? {
    readonly problem: 'This ability accepts a guest (its user may be null). Wrap it in allowGuests(...).';
} : unknown : unknown;
/** Runs ahead of every ability of its policy, for a signed-in user: true allows, false denies, nothing falls through. */
export type Before = (user: AuthUser, ability: string) => boolean | Decision | undefined | void | Promise<boolean | Decision | undefined | void>;
/** Every key of a policy is an ability, except `before`. */
export type PolicyShape<P> = {
    [K in keyof P]: K extends 'before' ? Before : Ability;
};
/** A policy as `definePolicy` returns it: its abilities, without `before`. */
export type Policy<P> = {
    readonly [K in Exclude<keyof P, 'before'>]: P[K];
};
/** Allows. Abilities may return `true` instead. */
export declare function allow(): Decision;
/** Denies with 403 and, when given, a message the user sees: `deny('Only the author can delete a post.')`. */
export declare function deny(message?: string): Decision;
/** Denies with 404, so the response does not confirm the record exists: for records of another account or team. */
export declare function denyAsNotFound(): Decision;
/** Marks an ability that also runs when nobody is signed in. Its user parameter is `User | null`. */
export declare function allowGuests<U = AuthUser, A extends unknown[] = []>(ability: (user: U | null, ...subjects: A) => Verdict | Promise<Verdict>): GuestAbility<U, A>;
/**
 * Groups a model's abilities, as a Laravel policy class does: `export const PostPolicy = definePolicy({ update: (user:
 * User, post: Post) => user.id === post.userId })`. `before`, when given, runs ahead of every ability for a signed-in
 * user. Abilities are used by reference: `authorize(PostPolicy.update, post)`.
 */
export declare function definePolicy<P extends object>(abilities: P & PolicyShape<P>): Policy<P>;
/**
 * Throws unless the signed-in user may: AuthorizationError (403, or 404 for `denyAsNotFound()`), or AuthenticationError
 * when nobody is signed in and the ability does not allow guests. `await authorize(PostPolicy.update, post)`.
 */
export declare function authorize<F extends Ability>(ability: F & GuestsMustBeWrapped<F>, ...subjects: Subjects<F>): Promise<void>;
/** Whether the signed-in user may; false for a guest unless the ability allows guests. For UI flags sent as props. */
export declare function can<F extends Ability>(ability: F & GuestsMustBeWrapped<F>, ...subjects: Subjects<F>): Promise<boolean>;
export {};
