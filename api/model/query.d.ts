import { type Operator, QueryBuilder, type QuerySource, type QueryState, type Row } from '../db/index.ts';
import { type CursorOptions, CursorPaginator, type PageOptions, Paginator, SimplePaginator } from '../pagination/index.ts';
import type { RelationKeys } from './keys.ts';
import { type ColumnMeta, type ModelMeta } from './meta.ts';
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
/** On a row read through a many-to-many relationship: its pivot row's keys and the columns the relationship reads. */
export declare const pivotKey: unique symbol;
/** On a row read through a through relationship: the parent key it was reached from. */
export declare const throughKey: unique symbol;
/** A relationship query of one row, as `post.related('comments')` makes it: the row, and the relationship. */
export interface RelationOwner {
    readonly parent: QueryModel;
    readonly row: object;
    readonly relation: ResolvedRelation;
}
/** What a many-to-many query reads from its pivot table. Column names. */
export interface PivotRead {
    readonly table: string;
    readonly foreignKey: string;
    readonly relatedKey: string;
    /** The columns the relationship asks for, read onto `.pivot` with the two keys. */
    readonly columns: readonly string[];
}
/** A column computed by a subquery: `commentsCount`, `tagsExists`, `ordersSumTotal`. */
export interface Computed {
    readonly alias: string;
    readonly kind: 'count' | 'exists' | 'sum';
}
/** What a model query needs from its model. The model module implements it; tests may too. */
export interface QueryModel {
    readonly table: string;
    readonly primaryKey: string;
    /** The column `fromRoute()` and `route()` use: the model's `routeKey`, or its primary key. */
    readonly routeKey: string;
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
    /** Creates a row as the model's `create()` does, on the connection given. */
    create(values: unknown, connection: string | undefined): Promise<object>;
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
    /** The name the table goes by in the query, when it is not its own: a subquery on the table its parent reads. */
    readonly alias: string | undefined;
    /** The columns subqueries compute, converted as they are read. */
    readonly computed: readonly Computed[];
    /** The pivot columns read beside the rows, for a many-to-many relationship. */
    readonly pivot: PivotRead | undefined;
    /** For `post.related(name)`: the row and the relationship. */
    readonly owner: RelationOwner | undefined;
    /** The rows are read through a through relationship, with the parent key each was reached from. */
    readonly through: boolean;
}
/** How a model query is made: what it loads and computes, and how its columns are written. */
export interface SourceOptions {
    readonly loads?: readonly LoadNode[] | undefined;
    readonly qualified?: boolean | undefined;
    readonly alias?: string | undefined;
    readonly computed?: readonly Computed[] | undefined;
    readonly pivot?: PivotRead | undefined;
    readonly owner?: RelationOwner | undefined;
    readonly through?: boolean | undefined;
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
/** What a many-to-many relationship reads from its pivot table; undefined for the other kinds. */
export declare function pivotRead(relation: ResolvedRelation): PivotRead | undefined;
/** A many-to-many query joined to its pivot table: `inner join posts_tags on posts_tags.tag_id = tags.id`. */
export declare function joinPivot(query: ModelQuery, relation: ResolvedRelation): ModelQuery;
/** A many-to-many query joined to its pivot table, reading the pivot's keys and columns beside each related row. */
export declare function readPivot(query: ModelQuery, relation: ResolvedRelation): ModelQuery;
/** Whether a relationship follows others. */
export declare function isThrough(relation: ResolvedRelation): boolean;
/**
 * The relationships a through relationship follows, each resolved on the model the one before it reaches. A path is
 * two or three relationships of the other kinds, and ends at the model the relationship declares.
 */
export declare function throughSteps(model: QueryModel, relation: ResolvedRelation): ResolvedRelation[];
/** A through relationship's query, joined back along its path: `owner` is the column matched against the parent's `parentKey`. */
export interface ThroughJoin {
    readonly query: ModelQuery;
    readonly owner: string;
    readonly parentKey: string;
}
/**
 * Joins the query of the last relationship's model back along the path, each table it passes under its own alias,
 * and applies the scopes the relationships on the way declare. The first relationship says which column holds the
 * parent's key.
 */
export declare function joinThrough(query: ModelQuery, steps: readonly ResolvedRelation[]): ThroughJoin;
/** A through relationship's query reading the whole rows (or the columns it chose) and the parent key each was reached from. */
export declare function readThrough(join: ThroughJoin): ModelQuery;
/** A relationship's query narrowed by its declared scope, then by the constraint a call gave. Each returns the query. */
export declare function narrow(relation: ResolvedRelation, query: ModelQuery, constrain: unknown, helper: string): ModelQuery;
/** A builder on the model's table that converts nothing it writes: what the model's own writes use. */
export declare function baseQuery(model: QueryModel, connection: string | undefined): QueryBuilder<object>;
/** `nodes` with `added` merged in: a relationship named twice is loaded once, with the later constraint. */
export declare function mergeLoads(nodes: readonly LoadNode[], added: readonly LoadNode[]): LoadNode[];
/**
 * The relationships named by the arguments of `with()`, `load()` and `loadMany()`: paths (`'user'`, `'comments.user'`),
 * or one name and a function that constrains its query. Each name is checked against the models it passes through.
 */
export declare function parseLoads(model: QueryModel, helper: string, args: readonly unknown[]): LoadNode[];
/**
 * A value a database rule looks up, as a value of the column, or undefined when it cannot be one: `abc` or `1.5` for
 * an integer column, a malformed UUID. The rule then fails without a query.
 */
export declare function lookupValue(column: ColumnMeta, value: unknown): unknown;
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
    /** The name the query's table goes by: its alias, or the table. */
    get tableName(): string;
    /** For `post.related(name)`: the row and the relationship. */
    get owner(): RelationOwner | undefined;
    /** Loads relationships with the rows: `with('user', 'comments.user')`, or `with('comments', (comments) => …)`. */
    with(...args: unknown[]): ModelQuery;
    /** The rows with related rows: `has('comments')`, `has('comments', '>=', 3)`, `has('comments.user')`. */
    has(path: string, operator?: Operator, count?: number): ModelQuery;
    orHas(path: string, operator?: Operator, count?: number): ModelQuery;
    /** The rows with related rows that match: `whereHas('comments', (comments) => comments.where('approved', true))`. */
    whereHas(path: string, constrain?: (query: ModelQuery) => unknown, operator?: Operator, count?: number): ModelQuery;
    orWhereHas(path: string, constrain?: (query: ModelQuery) => unknown, operator?: Operator, count?: number): ModelQuery;
    /** The rows without related rows: `doesntHave('comments')`. */
    doesntHave(path: string): ModelQuery;
    orDoesntHave(path: string): ModelQuery;
    /** The rows without related rows that match. */
    whereDoesntHave(path: string, constrain?: (query: ModelQuery) => unknown): ModelQuery;
    orWhereDoesntHave(path: string, constrain?: (query: ModelQuery) => unknown): ModelQuery;
    /** The rows a `belongsTo` relationship points from `rows` to: `whereBelongsTo(user)`, `whereBelongsTo(users, 'editor')`. */
    whereBelongsTo(rows: object | readonly object[], name?: string): ModelQuery;
    orWhereBelongsTo(rows: object | readonly object[], name?: string): ModelQuery;
    /** Adds `<name>Count` to each row: `withCount('comments')`, `withCount('comments', (comments) => …)`. */
    withCount(...args: unknown[]): ModelQuery;
    /** Adds `<name>Exists`, a boolean, to each row: `withExists('tags')`. */
    withExists(...args: unknown[]): ModelQuery;
    /** Adds `<name>Sum<Column>` to each row: `withSum('orders', 'total')` adds `ordersSumTotal`. */
    withSum(name: string, column: string, constrain?: (query: ModelQuery) => unknown): ModelQuery;
    /** Streams the rows one at a time. It cannot load relationships with them: lazyById() reads a page at a time and can. */
    cursor(): AsyncGenerator<object>;
    /**
     * The row a route parameter names, among the rows of this query: `Post.query().scope(published).fromRoute(request,
     * 'post')`, or `user.related('posts').fromRoute(request, 'post')`, which is a 404 for another user's post.
     */
    fromRoute(request: unknown, name: unknown, column?: unknown): Promise<object>;
    /** A page of rows and the total: `paginate(15)` reads `?page=` from the current request. */
    paginate(perPage?: number, options?: PageOptions): Promise<Paginator<object>>;
    /** A page of rows without the total: one query, reading one row more than a page to know whether another follows. */
    simplePaginate(perPage?: number, options?: PageOptions): Promise<SimplePaginator<object>>;
    /**
     * A page of rows after (or before) a position, by the query's order and then the primary key: rows added or removed
     * while a client pages do not shift the pages. `?cursor=` holds the position, signed.
     */
    cursorPaginate(perPage?: number, options?: CursorOptions): Promise<CursorPaginator<object>>;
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
