// Tokens: the names a run waits on and a resume delivers to. A token is a string such as `orders.42.approval`, or a
// `Token<T>` made by a `defineToken` factory, which also carries the type of the value, so that `run.waitFor()` gives a
// `T` and `workflow.resume()` takes one.
import { InvalidWorkflowError } from './errors.ts'

declare const tokenValue: unique symbol

/** A token whose value is a `T`: `surveyAnswered(user.id)`. Its `key` is the string the store keeps. */
export interface Token<T> {
    readonly key: string
    /** The type of the value: for the type checker only. */
    readonly [tokenValue]?: T
    toString(): string
}

/** A token, or its key as a string. */
export type TokenLike<T> = Token<T> | string

/** Makes tokens from an id and other parts: `surveyAnswered(42)` is `survey-answered.42`. */
export type TokenFactory<T> = (...parts: readonly (string | number)[]) => Token<T>

const tokenBrand = Symbol.for('mimar.workflow.token')

function made<T>(key: string): Token<T> {
    return Object.freeze({ [tokenBrand]: true, key, toString: () => key }) as Token<T>
}

/**
 * Defines a family of tokens with the type of their value:
 *
 * ```ts
 * export const surveyAnswered = defineToken<{ score: number }>('survey-answered')
 * await run.waitFor(surveyAnswered(input.userId))           // { score: number }
 * await workflow.resume(surveyAnswered(user.id), { score: 9 })
 * ```
 */
export function defineToken<T>(name: string): TokenFactory<T> {
    if (typeof name !== 'string' || name === '' || name !== name.trim() || name.length > 255) {
        throw new InvalidWorkflowError(
            `A token needs a name of 1 to 255 characters: defineToken('orders.approval'), not ${JSON.stringify(name)}.`,
        )
    }
    return (...parts) => {
        for (const part of parts) {
            if ((typeof part !== 'string' || part === '') && !(typeof part === 'number' && Number.isFinite(part))) {
                throw new InvalidWorkflowError(
                    `The token "${name}" was given the part ${JSON.stringify(part) ?? String(part)}. Parts are non-empty strings and finite numbers, such as a record's id.`,
                )
            }
        }
        return made<T>(tokenKey([name, ...parts.map(String)].join('.'), `the token "${name}"`))
    }
}

/** The key of a token or string, checked: 1 to 255 characters. */
export function tokenKey(token: TokenLike<unknown>, where: string): string {
    const key = typeof token === 'string' ? token : typeof token === 'object' && token !== null ? token.key : undefined
    if (typeof key !== 'string' || key === '' || key.length > 255) {
        throw new InvalidWorkflowError(
            `${where} needs a token: a string of 1 to 255 characters, such as \`orders.42.approval\`, or one made by defineToken(), not ${JSON.stringify(key ?? token) ?? String(token)}.`,
        )
    }
    return key
}

export function isToken(value: unknown): value is Token<unknown> {
    return typeof value === 'object' && value !== null && tokenBrand in value
}
