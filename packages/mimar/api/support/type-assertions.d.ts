/** `true` when `A` and `B` are the same type, `false` otherwise (including `any` against anything else). */
export type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => (T extends B ? 1 : 2) ? true : false;
/** Compiles only when its type argument is `true`: `assertTrue<Equal<Actual, Expected>>()`. */
export declare function assertTrue<T extends true>(): T | undefined;
/** Compiles only when `value` is assignable to `T`: `assertType<User>(auth.user()!)`. */
export declare function assertType<T>(value: T): T;
