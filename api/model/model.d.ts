import { type AnyEvent } from '../events/index.ts';
import { type PlainDataDescription, plainDataKey } from '../support/index.ts';
import { type Columns } from './columns.ts';
import { ModelQuery, type QueryModel } from './query.ts';
import { type Relation } from './relations.ts';
import type { ModelClass } from './types.ts';
/** Set on a model class while the boot check constructs it to look for field initializers. */
export declare const probeKey: unique symbol;
/** The methods every row has; a column cannot share a name with one. */
export declare const rowMethods: readonly string[];
interface RuntimeHooks {
    creating?(values: Record<string, unknown>): unknown;
    updating?(row: object, values: Record<string, unknown>): unknown;
    deleting?(row: object): unknown;
}
/** A model class as the runtime sees it. */
export interface RuntimeModel {
    new (): object;
    readonly name: string;
    readonly prototype: object;
    readonly table: string;
    readonly columns: Columns;
    primaryKey: string;
    routeKey?: string | undefined;
    hooks: RuntimeHooks;
}
/** `Post`, or `Model('posts')` for a class made by Model() and not extended. */
export declare function displayName(model: RuntimeModel): string;
/** What a model's queries need, made once per model class and kept on it. */
export declare function infoOf(model: RuntimeModel): QueryModel;
/** Whether a value is a model class: one made by Model(), or a class extending it. */
export declare function isModel(value: unknown): value is RuntimeModel;
/** The model's relationships, read once from `relations()` without a row. */
export declare function relationsOf(model: RuntimeModel): Readonly<Record<string, Relation>>;
/** The key `toWire()` (in `mimarjs/http`) looks for: a row's wire form is its JSON. */
declare const toWireKey: unique symbol;
/** The key `toWire()` asks first: the properties it sends of a row, which it converts itself, walking each value once. */
declare const wireKeysKey: unique symbol;
/** The key validation's database rules (`unique`, `exists`) ask a model under, so validation never imports the database. */
declare const presenceKey: unique symbol;
/** The base of every model. Its statics act on the model's table; its methods on one row. */
export declare class ModelBase {
    /** The primary key's property. */
    static primaryKey: string;
    /** The column `route()` and `fromRoute()` use for the model: the primary key unless a model names another. */
    static routeKey: string | undefined;
    /** Functions run around the model's own writes. */
    static hooks: RuntimeHooks;
    /** Dispatched after a row is created (after the transaction commits, inside one): `listen(Post.created, ({ model }) => …)`. */
    static get created(): AnyEvent;
    /** Dispatched after a row is updated, with the properties written: `listen(Post.updated, ({ model, changed }) => …)`. */
    static get updated(): AnyEvent;
    /** Dispatched after a row is deleted: `listen(Post.deleted, ({ model }) => …)`. */
    static get deleted(): AnyEvent;
    constructor();
    static query(this: RuntimeModel): ModelQuery;
    static on(this: RuntimeModel, connection: string): ModelQuery;
    static find(this: RuntimeModel, id: unknown): Promise<object | null>;
    static findOrFail(this: RuntimeModel, id: unknown): Promise<object>;
    static findMany(this: RuntimeModel, ids: readonly unknown[]): Promise<object[]>;
    /**
     * The row a route parameter names: `Post.fromRoute(request, 'post')`, by the model's route key, or by `column`.
     * ModelNotFoundError (404) when there is none, or when the value cannot be one of the column's.
     */
    static fromRoute(this: RuntimeModel, request: unknown, name: unknown, column?: unknown): Promise<object>;
    /**
     * For validation's `unique()` and `exists()`: whether a row holds a value in `column` (default: the primary key).
     * The column is checked when the rule is declared; the query joins the ambient transaction.
     */
    static [presenceKey](this: RuntimeModel, column: string | undefined, helper: string): Readonly<{
        column: string;
        exists(value: unknown, options: {
            ignore?: unknown;
            constrain?: (query: never) => unknown;
        }): Promise<boolean>;
    }>;
    static all(this: RuntimeModel): Promise<object[]>;
    /** Loads relationships onto rows already read, one query per relationship: `Post.loadMany(posts, 'user')`. */
    static loadMany(this: RuntimeModel, rows: readonly object[], ...args: unknown[]): Promise<object[]>;
    static create(this: RuntimeModel, values: unknown): Promise<object>;
    static destroy(this: RuntimeModel, ids: readonly unknown[]): Promise<number>;
    static firstOrCreate(this: RuntimeModel, attributes: unknown, values?: unknown): Promise<[object, boolean]>;
    static updateOrCreate(this: RuntimeModel, attributes: unknown, values?: unknown): Promise<object>;
    static insertMany(this: RuntimeModel, rows: readonly unknown[]): Promise<number>;
    static upsert(this: RuntimeModel, rows: readonly unknown[], uniqueBy: unknown, update?: readonly string[]): Promise<number>;
    relations(): Readonly<Record<string, Relation>>;
    update(values: unknown): Promise<this>;
    delete(): Promise<void>;
    increment(column: unknown, by?: number | bigint): Promise<this>;
    decrement(column: unknown, by?: number | bigint): Promise<this>;
    refresh(): Promise<this>;
    /** Loads relationships onto this row and returns it: `post.load('tags', 'comments.user')`. */
    load(...args: unknown[]): Promise<this>;
    /** A relationship of this row as a query of its related rows: `post.related('comments').where(…).get()`. */
    related(name: unknown): ModelQuery;
    /** The row as `toWire()` sends it: the same as its JSON. */
    [toWireKey](): Record<string, unknown>;
    /** The properties `toWire()` sends: the columns but the hidden ones, and the relationships loaded. */
    [wireKeysKey](): readonly string[];
    /** What a row is called when it is passed where plain data belongs: a cached value, a job's payload. */
    [plainDataKey](): PlainDataDescription;
    /** The columns, minus hidden ones, and the relationships loaded, recursively. */
    toJSON(): Record<string, unknown>;
}
/**
 * A model's base class: `class Post extends Model('posts', { id: column.id(), title: column.string() }) {}`. The table
 * name is explicit; property names are camelCase and their columns the snake_case form.
 */
export declare function Model<const T extends string, C extends Columns>(table: T, columns: C): ModelClass<T, C>;
export {};
