/** Splits `text` at `separator` where it is outside quotes, comments and parentheses. Blank parts are dropped. */
export declare function splitTopLevel(text: string, separator: ',' | ';'): string[];
/** The text without its comments, for telling a statement from a comment. */
export declare function withoutComments(text: string): string;
/** A `create table` statement's column definitions and table constraints, and the options after them (`strict`). */
export declare function parseCreateTable(text: string): {
    readonly definitions: readonly string[];
    readonly tail: string;
};
/** The name a column definition starts with. */
export declare function leadingName(definition: string): string;
/** A table constraint (`primary key (…)`, `constraint … foreign key …`), not a column. */
export declare function isConstraint(definition: string): boolean;
/** The name of a `constraint "name" …` definition, or null. */
export declare function constraintName(definition: string): string | null;
/** Whether a definition is the table's primary key constraint. */
export declare function isPrimaryConstraint(definition: string): boolean;
/** Every name a fragment mentions, quoted or bare, in lower case. String literals are not names. */
export declare function namesIn(text: string): Set<string>;
/** The part of a `create index` statement after the table name: its columns, and a `where` clause if any. */
export declare function indexedPart(text: string): string;
/** A `create index` statement with another index name. */
export declare function renameIndexStatement(text: string, quoted: string): string;
