/** `'Hello World!'` → `'hello-world'`. Accents are removed; anything else that is not a letter or digit separates words. */
export declare function slug(text: string, separator?: string): string;
/** `'publishedAt'` → `'published_at'`. */
export declare function snake(text: string): string;
/** `'published_at'` → `'published-at'`. */
export declare function kebab(text: string): string;
/** `'published_at'` → `'publishedAt'`. */
export declare function camel(text: string): string;
/** `'blog_post'` → `'BlogPost'`. */
export declare function studly(text: string): string;
/** `'the quick brown fox'` → `'The Quick Brown Fox'`. */
export declare function title(text: string): string;
/** Cuts text to `length` characters (not counting the ending) and adds `end` when it was cut. */
export declare function limit(text: string, length: number, end?: string): string;
/** Replaces characters with `character` from `start` (negative counts from the end) for `length` characters. */
export declare function mask(text: string, character: string, start: number, length?: number): string;
/** A random string of URL-safe characters (`A–Z a–z 0–9 - _`), from the system's secure random source. */
export declare function random(length?: number): string;
/** A version 7 UUID: time-ordered, so rows inserted later sort later. */
export declare function uuid(timestamp?: number): string;
/** A ULID: 26 characters, time-ordered, case-insensitive. */
export declare function ulid(timestamp?: number): string;
/** Whether `value` matches `pattern`, where `*` matches any run of characters: `matches('admin/*', path)`. */
export declare function matches(pattern: string | readonly string[], value: string): boolean;
/** Escapes the five characters that are special in HTML text and attribute values. */
export declare function escapeHtml(text: string): string;
