// Authorization: one policy per model, abilities passed by reference. `definePolicy({ update: (user, post) => … })`
// groups a model's abilities; `authorize(PostPolicy.update, post)` throws when the signed-in user may not, and
// `can(PostPolicy.update, post)` answers yes or no. A plain ability never sees a guest; `allowGuests(...)` lets one.
import { MimarError } from '../errors/index.ts'
import { currentUser } from '../scope/index.ts'
import type { AuthUser } from './auth.ts'
import { AuthenticationError, AuthorizationError } from './errors.ts'

/** The outcome of an ability that says more than yes or no: a message, or a 404 that hides that the record exists. */
export interface Decision {
    readonly allowed: boolean
    readonly message?: string
    readonly status?: 403 | 404
}

/** What an ability returns. */
export type Verdict = boolean | Decision

/** An ability: the signed-in user, then the records it is about. */
// biome-ignore lint/suspicious/noExplicitAny: an ability's user and subjects are whatever the application declares.
export type Ability = (user: any, ...subjects: any[]) => Verdict | Promise<Verdict>

const guests: unique symbol = Symbol('mimar.allowGuests')
const policyAbility: unique symbol = Symbol('mimar.policyAbility')

/** The mark `allowGuests(...)` puts on an ability. */
export interface AllowsGuests {
    readonly [guests]: true
}

/** An ability that also runs when nobody is signed in: its user is `null` then. */
export type GuestAbility<U, A extends unknown[]> = ((user: U | null, ...subjects: A) => Verdict | Promise<Verdict>) & AllowsGuests

/** The subjects an ability takes after the user. */
// biome-ignore lint/suspicious/noExplicitAny: matches any user type.
export type Subjects<F> = F extends (user: any, ...subjects: infer A) => any ? A : never

/** An ability whose user may be `null` but that is not wrapped would never see a guest: the call site says so. */
export type GuestsMustBeWrapped<F> = F extends AllowsGuests
    ? unknown
    : // biome-ignore lint/suspicious/noExplicitAny: matches any subjects.
      F extends (user: infer U, ...subjects: any[]) => any
      ? null extends U
          ? { readonly problem: 'This ability accepts a guest (its user may be null). Wrap it in allowGuests(...).' }
          : unknown
      : unknown

/** Runs ahead of every ability of its policy, for a signed-in user: true allows, false denies, nothing falls through. */
export type Before = (
    user: AuthUser,
    ability: string,
) => boolean | Decision | undefined | void | Promise<boolean | Decision | undefined | void>

/** Every key of a policy is an ability, except `before`. */
export type PolicyShape<P> = { [K in keyof P]: K extends 'before' ? Before : Ability }

/** A policy as `definePolicy` returns it: its abilities, without `before`. */
export type Policy<P> = { readonly [K in Exclude<keyof P, 'before'>]: P[K] }

interface PolicyAbility {
    readonly name: string
    readonly before: Before | undefined
}

type Marked = Ability & { readonly [guests]?: true; readonly [policyAbility]?: PolicyAbility }

const allowed: Decision = Object.freeze({ allowed: true })
const denied: Decision = Object.freeze({ allowed: false, status: 403 })

/** Allows. Abilities may return `true` instead. */
export function allow(): Decision {
    return allowed
}

/** Denies with 403 and, when given, a message the user sees: `deny('Only the author can delete a post.')`. */
export function deny(message?: string): Decision {
    return message === undefined ? denied : Object.freeze({ allowed: false, status: 403, message })
}

/** Denies with 404, so the response does not confirm the record exists: for records of another account or team. */
export function denyAsNotFound(): Decision {
    return Object.freeze({ allowed: false, status: 404 })
}

/** Marks an ability that also runs when nobody is signed in. Its user parameter is `User | null`. */
export function allowGuests<U = AuthUser, A extends unknown[] = []>(
    ability: (user: U | null, ...subjects: A) => Verdict | Promise<Verdict>,
): GuestAbility<U, A> {
    if (typeof ability !== 'function') {
        throw new MimarError('E_NOT_AN_ABILITY', 'allowGuests() takes an ability: allowGuests((user: User | null, post: Post) => …).')
    }
    const wrapped = (user: U | null, ...subjects: A) => ability(user, ...subjects)
    Object.defineProperty(wrapped, 'name', { value: ability.name })
    Object.defineProperty(wrapped, guests, { value: true })
    return wrapped as unknown as GuestAbility<U, A>
}

/**
 * Groups a model's abilities, as a Laravel policy class does: `export const PostPolicy = definePolicy({ update: (user:
 * User, post: Post) => user.id === post.userId })`. `before`, when given, runs ahead of every ability for a signed-in
 * user. Abilities are used by reference: `authorize(PostPolicy.update, post)`.
 */
export function definePolicy<P extends object>(abilities: P & PolicyShape<P>): Policy<P> {
    if (typeof abilities !== 'object' || abilities === null) {
        throw new MimarError('E_INVALID_POLICY', 'definePolicy() takes the abilities: definePolicy({ update: (user, post) => … }).')
    }
    const source = abilities as Record<string, unknown>
    const before = source.before
    if (before !== undefined && typeof before !== 'function') {
        throw new MimarError(
            'E_INVALID_POLICY',
            'definePolicy(): before is not a function. It is (user, ability) => true, false or nothing.',
        )
    }
    const policy: Record<string, Ability> = {}
    for (const [name, ability] of Object.entries(source)) {
        if (name === 'before') continue
        if (typeof ability !== 'function') {
            throw new MimarError(
                'E_INVALID_POLICY',
                `definePolicy(): "${name}" is not a function. Every key of a policy is an ability, except before.`,
            )
        }
        const original = ability as Marked
        const bound = (...args: unknown[]) => original(...(args as [unknown]))
        Object.defineProperty(bound, 'name', { value: name })
        Object.defineProperty(bound, policyAbility, { value: Object.freeze({ name, before: before as Before | undefined }) })
        if (original[guests] === true) Object.defineProperty(bound, guests, { value: true })
        policy[name] = bound
    }
    return Object.freeze(policy) as Policy<P>
}

function describe(value: unknown): string {
    if (value === undefined) return 'nothing'
    if (value === null) return 'null'
    if (typeof value === 'object') return 'an object without "allowed"'
    return `${typeof value} ${String(value)}`
}

function verdict(value: unknown, name: string): Decision {
    if (value === true) return allowed
    if (value === false) return denied
    if (typeof value === 'object' && value !== null && typeof (value as Decision).allowed === 'boolean') return value as Decision
    throw new MimarError(
        'E_INVALID_VERDICT',
        `The ability ${name || '(anonymous)'} returned ${describe(value)}. An ability returns true, false, allow(), deny() or denyAsNotFound().`,
    )
}

/** The decision for the current user, or null when a guest reaches an ability that does not allow guests. */
async function decide(helper: string, ability: unknown, subjects: readonly unknown[]): Promise<Decision | null> {
    if (typeof ability !== 'function') {
        throw new MimarError(
            'E_NOT_AN_ABILITY',
            `${helper}() takes an ability, not ${describe(ability)}: ${helper}(PostPolicy.update, post). Abilities are passed by reference, never by name.`,
        )
    }
    const marked = ability as Marked
    const user = currentUser()
    if (user === null && marked[guests] !== true) return null
    const info = marked[policyAbility]
    if (user !== null && info?.before !== undefined) {
        const early: unknown = await info.before(user as AuthUser, info.name)
        if (early !== undefined && early !== null) return verdict(early, 'before')
    }
    return verdict(await marked(user, ...subjects), marked.name)
}

/**
 * Throws unless the signed-in user may: AuthorizationError (403, or 404 for `denyAsNotFound()`), or AuthenticationError
 * when nobody is signed in and the ability does not allow guests. `await authorize(PostPolicy.update, post)`.
 */
export async function authorize<F extends Ability>(ability: F & GuestsMustBeWrapped<F>, ...subjects: Subjects<F>): Promise<void> {
    const decision = await decide('authorize', ability, subjects)
    if (decision === null) throw new AuthenticationError()
    if (!decision.allowed) throw new AuthorizationError(decision)
}

/** Whether the signed-in user may; false for a guest unless the ability allows guests. For UI flags sent as props. */
export async function can<F extends Ability>(ability: F & GuestsMustBeWrapped<F>, ...subjects: Subjects<F>): Promise<boolean> {
    const decision = await decide('can', ability, subjects)
    return decision?.allowed === true
}
