export type Messages = Readonly<Record<string, string>>;
export declare const english: Messages;
/** `publishedAt` → "published at", `tags.0` → "tags.0". */
export declare function attributeName(path: string): string;
/** Fills the placeholders of a message. */
export declare function fill(template: string, values: Readonly<Record<string, unknown>>): string;
