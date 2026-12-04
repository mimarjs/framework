import { QueryBuilder, type QuerySource, type QueryState, type Row } from '../db/index.ts';
import type { RelationKeys } from './keys.ts';
import { type ModelMeta } from './meta.ts';
import type { Relation } from './relations.ts';
/** A relationship of a model, with the related model and the keys resolved. */
export interface ResolvedRelation {
    readonly name: string;
    readonly relation: Relation;
    readonly related: QueryModel;
    readonly keys: RelationKeys;
}
/** One relationship to load: the constraint on its query, and what to load on its rows in turn. */
export interface LoadNode {
    readonly name: string;
    readonly constrain: ((query: ModelQuery) => unknown) | undefined;
    readonly children: readonly LoadNode[];
}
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
    /** The names of the model's relationships. */
    readonly relationNames: readonly string[];
    /** A relationship, resolved. UnknownRelationError when the model declares none of that name. */
    relation(name: string): ResolvedRelation;
    /** Loads relationships onto rows read from this model, with one query per relationship. */
    load(rows: readonly object[], nodes: readonly LoadNode[], connection: string | undefined): Promise<void>;
}
/** A non-enumerable mark on a row: the connection it was read from, so that its writes go there too. */
export declare const connectionKey: unique symbol;
export interface ModelSource extends QuerySource<object> {
    readonly model: QueryModel;
    readonly connection: string | undefined;
    /** The relationships to load onto the rows read. */
    readonly loads: readonly LoadNode[];
    /** Property names are written with the table (`posts.title`), for queries that join another table. */
    readonly qualified: boolean;
}
/** How a model query is made: on which connection, with what to load, and whether its columns carry the table. */
interface SourceOptions {
    readonly loads?: readonly LoadNode[];
    readonly qualified?: boolean;
}
/**
 * A row as the application receives it. In `local` and `testing` it is wrapped so that reading a relationship it did
 * not load throws RelationNotLoadedError instead of giving undefined; in production it is the row itself.
 */
export declare function guardRow(model: QueryModel, row: object): object;
/** A result row as a model instance, or as a plain object with the chosen columns. */
export declare function hydrateRow(model: QueryModel, row: Row, whole: boolean, connection: string | undefined): object;
/** The source of a model's queries: its connection, its column names, its instances, the relationships to load. */
export declare function modelSource(model: QueryModel, connection: string | undefined, options?: SourceOptions): ModelSource;
/** A builder on the model's table that converts nothing it writes: what the model's own writes use. */
export declare function baseQuery(model: QueryModel, connection: string | undefined): QueryBuilder<object>;
/** `nodes` with `added` merged in: a relationship named twice is loaded once, with the later constraint. */
export declare function mergeLoads(nodes: readonly LoadNode[], added: readonly LoadNode[]): LoadNode[];
/**
 * The relationships named by the arguments of `with()`, `load()` and `loadMany()`: paths (`'user'`, `'comments.user'`),
 * or one name and a function that constrains its query. Each name is checked against the models it passes through.
 */
export declare function parseLoads(model: QueryModel, helper: string, args: readonly unknown[]): LoadNode[];
/** The runtime query of a model. */
export declare class ModelQuery extends QueryBuilder<object> {
    #private;
    constructor(source: ModelSource, state?: QueryState);
    /** A query on the model's table. `qualified` writes the table before each column, for queries that join. */
    static for(model: QueryModel, connection: string | undefined, options?: SourceOptions): ModelQuery;
    /** The model the query reads. */
    get model(): QueryModel;
    /** The connection the query runs on: undefined for the current one. */
    get connection(): string | undefined;
    /** The relationships the query loads. */
    get loads(): readonly LoadNode[];
    /** Loads relationships with the rows: `with('user', 'comments.user')`, or `with('comments', (comments) => …)`. */
    with(...args: unknown[]): ModelQuery;
    /** Streams the rows one at a time. It cannot load relationships with them: lazyById() reads a page at a time and can. */
    cursor(): AsyncGenerator<object>;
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
export {};
