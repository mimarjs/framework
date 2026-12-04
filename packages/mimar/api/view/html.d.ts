import { MimarError } from '../errors/index.ts';
/** Markup that is already safe: inserted as it is. Made only by `html` and `html.raw()`. */
export declare class Html {
    #private;
    constructor(text: string);
    toString(): string;
    toJSON(): string;
}
export declare function isHtml(value: unknown): value is Html;
/** Thrown for a value interpolated where it cannot be made safe. */
export declare class UnsafeInterpolationError extends MimarError {
    constructor(message: string);
}
/** A URL attribute's value with a scheme other than http, https, mailto or tel becomes `about:invalid#unsafe`. */
export declare function safeUrl(value: string): string;
/**
 * Builds markup. `null`, `undefined` and `false` render nothing; arrays are joined; `Html` values are inserted as they
 * are; everything else is escaped for where it lands.
 */
export declare const html: {
    (strings: TemplateStringsArray, ...values: unknown[]): Html;
    /** Markup inserted without escaping. The one thing to look for in a security review. */
    raw(markup: string): Html;
};
