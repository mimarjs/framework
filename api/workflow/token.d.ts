declare const tokenValue: unique symbol;
/** A token whose value is a `T`: `surveyAnswered(user.id)`. Its `key` is the string the store keeps. */
export interface Token<T> {
    readonly key: string;
    /** The type of the value: for the type checker only. */
    readonly [tokenValue]?: T;
    toString(): string;
}
/** A token, or its key as a string. */
export type TokenLike<T> = Token<T> | string;
/** Makes tokens from an id and other parts: `surveyAnswered(42)` is `survey-answered.42`. */
export type TokenFactory<T> = (...parts: readonly (string | number)[]) => Token<T>;
/**
 * Defines a family of tokens with the type of their value:
 *
 * ```ts
 * export const surveyAnswered = defineToken<{ score: number }>('survey-answered')
 * await run.waitFor(surveyAnswered(input.userId))           // { score: number }
 * await workflow.resume(surveyAnswered(user.id), { score: 9 })
 * ```
 */
export declare function defineToken<T>(name: string): TokenFactory<T>;
/** The key of a token or string, checked: 1 to 255 characters. */
export declare function tokenKey(token: TokenLike<unknown>, where: string): string;
export declare function isToken(value: unknown): value is Token<unknown>;
export {};
