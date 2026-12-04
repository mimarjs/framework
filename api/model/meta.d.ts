import type { ColumnOptions, Columns } from './columns.ts';
export interface ColumnMeta {
    /** The property: `publishedAt`. */
    readonly property: string;
    /** The database column: `published_at`. */
    readonly name: string;
    readonly options: ColumnOptions;
}
export interface ModelMeta {
    readonly table: string;
    readonly columns: readonly ColumnMeta[];
    readonly byProperty: ReadonlyMap<string, ColumnMeta>;
    readonly byName: ReadonlyMap<string, ColumnMeta>;
    readonly hidden: ReadonlySet<string>;
}
/** The metadata of a model's columns. Throws when two properties name the same database column. */
export declare function describeColumns(model: string, table: string, columns: Columns): ModelMeta;
/** A stored value as its column's declared type. */
export declare function readModelValue(model: string, column: ColumnMeta, value: unknown): unknown;
