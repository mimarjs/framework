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
/**
 * Sets a column's value on a row. A hidden column's property is not enumerable, so JSON, `toWire`, spreading, log lines
 * and `util.inspect` all leave it out, while `row.password` still reads it.
 */
export declare function setColumn(row: object, column: ColumnMeta, value: unknown): void;
/** Sets values by property on a row of the model; a property that is not a column is set as it is. */
export declare function assignColumns(meta: ModelMeta, row: object, values: Readonly<Record<string, unknown>>): void;
/** A stored value as its column's declared type. */
export declare function readModelValue(model: string, column: ColumnMeta, value: unknown): unknown;
