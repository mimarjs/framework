/** The parameters a path supplies: `PathParams<'/posts/{post}/comments/{comment?}'>` is `{ post: string; comment?: string }`. */
export type PathParams<Path extends string> = Path extends `${string}{${infer Param}}${infer Rest}` ? (Param extends `${infer Name}?` ? {
    [K in Name]?: string;
} : Param extends `${infer Name}...` ? {
    [K in Name]: string;
} : {
    [K in Param]: string;
}) & PathParams<Rest> : {};
export type Segment = {
    readonly kind: 'static';
    readonly value: string;
} | {
    readonly kind: 'param';
    readonly name: string;
    readonly optional: boolean;
} | {
    readonly kind: 'rest';
    readonly name: string;
};
/** `/posts/` and `posts` become `/posts`; repeated slashes collapse. */
export declare function normalizePath(path: string): string;
export declare function joinPaths(prefix: string, path: string): string;
/** Parses a route path and checks its syntax. */
export declare function parsePath(path: string): Segment[];
/** The parameter names of a path, in order. */
export declare function parameterNames(segments: readonly Segment[]): string[];
