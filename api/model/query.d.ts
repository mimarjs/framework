import { QueryBuilder, type QuerySource, type QueryState, type Row } from '../db/index.ts';
import { type ModelMeta } from './meta.ts';
/** What a model query needs from its model. The model module implements it; tests may too. */
export interface QueryModel {
    readonly table: string;
    readonly primaryKey: string;
    readonly prototype: object;
    /** `Post`, for messages. */
    readonly displayName: string;
    readonly meta: ModelMeta;
    /** Values for `update()` and `increment()` through the query: converted for storage, `updatedAt` added. */
    prepareUpdate(values: unknown, helper: string): Promise<Record<string, unknown>>;
}
/** A non-enumerable mark on a row: the connection it was read from, so that its writes go there too. */
export declare const connectionKey: unique symbol;
export interface ModelSource extends QuerySource<object> {
    readonly model: QueryModel;
    readonly connection: string | undefined;
}
/** A result row as a model instance, or as a plain object with the chosen columns. */
export declare function hydrateRow(model: QueryModel, row: Row, whole: boolean, connection: string | undefined): object;
/** The source of a model's queries: its connection, its column names, its instances. */
export declare function modelSource(model: QueryModel, connection: string | undefined): ModelSource;
/** A builder on the model's table that converts nothing it writes: what the model's own writes use. */
export declare function baseQuery(model: QueryModel, connection: string | undefined): QueryBuilder<object>;
/** The runtime query of a model. */
export declare class ModelQuery extends QueryBuilder<object> {
    #private;
    constructor(source: ModelSource, state?: QueryState);
    /** A query on the model's table. */
    static for(model: QueryModel, connection: string | undefined): ModelQuery;
    /** The row with the key; ModelNotFoundError (404) when there is none. */
    findOrFail(id: unknown): Promise<object>;
    /** The rows with these keys, in no particular order. */
    findMany(ids: readonly unknown[]): Promise<object[]>;
    firstOrFail(): Promise<object>;
    sole(): Promise<object>;
    value<V = unknown>(column: string): Promise<V | null>;
    pluck<V = unknown>(column: string): Promise<V[]>;
    min<V = unknown>(column: string): Promise<V | null>;
    max<V = unknown>(column: string): Promise<V | null>;
    /** Writes the values to every matching row: converted for storage, with `updatedAt`, but without hooks. */
    update(values: Record<string, unknown>): Promise<number>;
    increment(column: string, by?: number | bigint, extra?: Record<string, unknown>): Promise<number>;
    decrement(column: string, by?: number | bigint, extra?: Record<string, unknown>): Promise<number>;
}
