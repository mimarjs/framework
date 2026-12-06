// The types of a model: its class (the statics), its rows (the instance methods) and its typed query. They are
// written out here rather than inferred from the runtime classes, because the runtime query builder takes any column
// name and the model narrows them to its own.
import type { CompiledSql, FullTextOptions, LikeOptions, Operator, Sql, Subqueryable } from '../db/index.ts'
import type { EventDefinition } from '../events/index.ts'
import type { CursorOptions, CursorPaginator, PageOptions, Paginator, SimplePaginator } from '../pagination/index.ts'
import type { Columns, CreateValues, HiddenColumn, NumericColumn, ReadValue, Row, UpdateValues } from './columns.ts'
import type { RelatedKey, SyncChanges, ToggleChanges } from './related.ts'
import type { BelongsToMany, Relation } from './relations.ts'

/** The static side of any model class. */
export interface AnyModel {
    new (): object
    readonly table: string
    readonly columns: Columns
}

/** A model's column (property) names. */
export type ColumnName<M extends AnyModel> = Extract<keyof M['columns'], string>

/** The value a row holds in a column. */
export type ValueOf<M extends AnyModel, K extends ColumnName<M>> = ReadValue<M['columns'][K]>

/** The model's columns holding numbers. */
export type NumericColumnName<M extends AnyModel> = Extract<NumericColumn<M['columns']>, string>

/** A JSON column, or a path into one: `'meta'`, `'meta->canonical'`. */
export type JsonPath<M extends AnyModel> = ColumnName<M> | `${ColumnName<M>}->${string}`

/** Values that stand for themselves in a condition: a `sql` fragment, or a query used as a subquery. */
export type Expression = Sql | Subqueryable

type Falsy = false | 0 | 0n | '' | null | undefined

// ── relationships ────────────────────────────────────────────────────────────────────────────────────────────────────
// Everything here starts from a row type `I`, so that a row's own methods can use it through `this`.

/** The relationships a row's class declares: the type its `relations()` returns. */
type RelationsOf<I> = I extends { relations(): infer R } ? R : {}

/** The names of a row's relationships. A model that declares none has none (not every string). */
export type RelationName<I> = string extends keyof RelationsOf<I> ? never : Extract<keyof RelationsOf<I>, string>

type RelationDef<I, N extends string> = N extends keyof RelationsOf<I> ? RelationsOf<I>[N] : never

/** The model class a relationship points at. */
export type RelatedModel<I, N extends string> =
    RelationDef<I, N> extends { readonly related: () => infer R } ? (R extends AnyModel ? R : never) : never

type RelatedRow<I, N extends string> = InstanceType<RelatedModel<I, N>>

/** Whether a `belongsTo` can find no row: its foreign key (`<name>Id` unless named) is nullable, or unknown. */
type ForeignKeyIsNullable<I, N extends string, FK> = (FK extends string ? FK : `${N}Id`) extends infer Key
    ? Key extends keyof I
        ? null extends I[Key]
            ? true
            : false
        : true
    : true

type PivotOf<D> =
    D extends BelongsToMany<unknown, infer P> ? ([P] extends [never] ? {} : { readonly pivot: { readonly [K in P]: unknown } }) : {}

/** What a loaded relationship holds, `Item` being one related row as it was loaded. */
export type RelationValue<I, N extends string, Item> =
    RelationDef<I, N> extends { readonly kind: 'belongsTo'; readonly foreignKey: infer FK }
        ? ForeignKeyIsNullable<I, N, FK> extends true
            ? Item | null
            : Item
        : RelationDef<I, N> extends { readonly kind: 'hasOne' }
          ? Item | null
          : RelationDef<I, N> extends { readonly kind: 'hasMany' }
            ? Item[]
            : RelationDef<I, N> extends { readonly kind: 'belongsToMany' }
              ? (Item & PivotOf<RelationDef<I, N>>)[]
              : RelationDef<I, N> extends { readonly kind: 'hasManyThrough' }
                ? Item[]
                : RelationDef<I, N> extends { readonly kind: 'hasOneThrough' }
                  ? Item | null
                  : never

type Path2<I> = { [K in RelationName<I>]: `${K}.${RelationName<RelatedRow<I, K>>}` }[RelationName<I>]
type Path3<I> = { [K in RelationName<I>]: `${K}.${Path2<RelatedRow<I, K>>}` }[RelationName<I>]

/** A relationship, or a path through them: `'user'`, `'comments.user'`, at most three deep. */
export type RelationPath<I> = RelationName<I> | Path2<I> | Path3<I>

type LoadPath<I, P extends string> = P extends `${infer Head}.${infer Tail}`
    ? { readonly [K in Head]: RelationValue<I, Head, RelatedRow<I, Head> & LoadedRelations<RelatedRow<I, Head>, Tail>> }
    : { readonly [K in P]: RelationValue<I, P, RelatedRow<I, P>> }

type UnionToIntersection<U> = (U extends unknown ? (x: U) => void : never) extends (x: infer I) => void ? I : never

/** The relationships of the paths `P`, as loaded onto a row of type `I`. */
export type LoadedRelations<I, P extends string> = UnionToIntersection<P extends unknown ? LoadPath<I, P> : never>

/**
 * A row with relationships loaded: `Loaded<Post, 'user' | 'comments.user'>` is a `Post` whose `user` and `comments`
 * (each with its `user`) can be read. For a function that needs them: `(post: Loaded<Post, 'user'>) => post.user.name`.
 */
export type Loaded<I, P extends RelationPath<I>> = I & LoadedRelations<I, P>

/** A constraint on a relationship's query, as `with()` and `load()` take it. `Q` is the row type it returns. */
type Constraint<I, K extends string, Q> = (query: Query<RelatedModel<I, K>>) => Query<RelatedModel<I, K>, Q>

/** The relationships of a row that hold many rows: those `withCount()` and `withSum()` aggregate. */
export type ManyRelationName<I> = {
    [K in RelationName<I>]: RelationDef<I, K> extends { readonly kind: 'hasMany' | 'belongsToMany' | 'hasManyThrough' } ? K : never
}[RelationName<I>]

type PathTarget<I, P extends string> = P extends `${infer Head}.${infer Tail}` ? PathTarget<RelatedRow<I, Head>, Tail> : RelatedModel<I, P>

/** The model at the end of a relationship path: of a post, `'comments.user'` is `User`. */
export type ModelAt<I, P extends string> = PathTarget<I, P> extends infer M extends AnyModel ? M : never

/** A constraint on the last relationship of a path, as `whereHas()` takes it. */
type PathConstraint<I, P extends string, Q> = (query: Query<ModelAt<I, P>>) => Query<ModelAt<I, P>, Q>

type IsUnion<T, U = T> = T extends unknown ? ([U] extends [T] ? false : true) : never

/** The `belongsTo` relationships of `I` that point at rows like `T`. */
type BelongsToNames<I, T> = {
    [K in RelationName<I>]: RelationDef<I, K> extends { readonly kind: 'belongsTo' } ? (T extends RelatedRow<I, K> ? K : never) : never
}[RelationName<I>]

/**
 * What follows the rows of `whereBelongsTo()`: the relationship's name, optional when exactly one `belongsTo` points
 * at their model, required when several do, and impossible when none does.
 */
type BelongsToArguments<I, T> = [BelongsToNames<I, T>] extends [never]
    ? [name: never]
    : true extends IsUnion<BelongsToNames<I, T>>
      ? [name: BelongsToNames<I, T>]
      : [name?: BelongsToNames<I, T>]

type Counted<K extends string> = { readonly [N in K as `${N}Count`]: number }
type Existing<K extends string> = { readonly [N in K as `${N}Exists`]: boolean }
type Summed<K extends string, C extends string> = { readonly [N in K as `${N}Sum${Capitalize<C>}`]: number }

/** The foreign keys of the `belongsTo` relationships of `T` that point back at rows like `I`. */
type InverseForeignKeys<I, T> = {
    [B in RelationName<T>]: RelationDef<T, B> extends { readonly kind: 'belongsTo'; readonly foreignKey: infer FK }
        ? I extends RelatedRow<T, B>
            ? FK extends string
                ? FK
                : `${B}Id`
            : never
        : never
}[RelationName<T>]

/** `V` with the keys `K` optional. */
type Optional<V, K extends PropertyKey> = Omit<V, K> & Partial<Pick<V, Extract<K, keyof V>>>

/**
 * The values `create()` takes through a hasMany or hasOne, whose foreign key comes from the row. A key the declaration
 * names is left out. Otherwise the type cannot tell the key, so the keys of the related model's `belongsTo`
 * relationships back at this one are optional.
 */
type RelatedCreateValues<I, K extends string> =
    RelationDef<I, K> extends { readonly foreignKey: infer FK extends string }
        ? Omit<CreateValues<RelatedModel<I, K>['columns']>, FK>
        : Optional<CreateValues<RelatedModel<I, K>['columns']>, InverseForeignKeys<I, RelatedRow<I, K>>>

/** The pivot columns a write may set: those the relationship reads, but not the timestamps it fills. */
type PivotValues<P extends string> = [Exclude<P, 'created_at' | 'updated_at'>] extends [never]
    ? { readonly [column: string]: never }
    : { readonly [C in Exclude<P, 'created_at' | 'updated_at'>]?: unknown }

/** Related rows given by key, or as rows. */
type RelatedKeys<T> = RelatedKey | T | readonly (RelatedKey | T)[]

/** The writes of a `belongsToMany` through `post.related('tags')`. `P` is the pivot columns, `T` the related row. */
export interface PivotWrites<P extends string, T> {
    /**
     * Links rows through the pivot table: `attach([1, 2])`, `attach(tag, { note })`, or with each row's own pivot
     * columns: `attach(new Map([[1, { note }]]))`.
     */
    attach(ids: RelatedKeys<T>, values?: PivotValues<P>): Promise<void>
    attach(ids: ReadonlyMap<RelatedKey, PivotValues<P>>): Promise<void>
    /** Unlinks rows: `detach([2])`, or every linked row with `detach()`. Returns the number unlinked. */
    detach(ids?: RelatedKeys<T>): Promise<number>
    /** Makes the linked rows exactly these, in one transaction, and says what changed. */
    sync(ids: readonly (RelatedKey | T)[] | ReadonlyMap<RelatedKey, PivotValues<P>>): Promise<SyncChanges>
    /** Links the rows not linked and unlinks those that are. */
    toggle(ids: RelatedKeys<T>, values?: PivotValues<P>): Promise<ToggleChanges>
}

/** `post.related(name)`: the relationship as a query of the related rows, with the writes its kind allows. */
export type RelatedQuery<I, K extends string> =
    RelationDef<I, K> extends { readonly kind: 'hasMany' | 'hasOne' }
        ? Query<RelatedModel<I, K>> & {
              /** Creates a related row that points at this one: the foreign key comes from this row. */
              create(values: RelatedCreateValues<I, K>): Promise<RelatedRow<I, K>>
          }
        : RelationDef<I, K> extends BelongsToMany<unknown, infer P>
          ? Query<RelatedModel<I, K>, RelatedRow<I, K> & PivotOf<RelationDef<I, K>>> & PivotWrites<P, RelatedRow<I, K>>
          : Query<RelatedModel<I, K>>

/**
 * A query on a model's table: `Post.query().where('votes', '>', 100).latest().get()`. The builder of `db.table()`, with
 * column names and values checked against the model and rows returned as instances. Clauses return a new query.
 * `R` is the type of a result row: the model's instance, or the picked columns after `select()`.
 */
export interface Query<M extends AnyModel, R = InstanceType<M>> extends Subqueryable {
    // ── selecting ──
    /** Reads only these columns. The results are plain objects with them, not instances. */
    select<K extends ColumnName<M>>(...columns: K[]): Query<M, { readonly [P in K]: ValueOf<M, P> }>
    distinct(): this

    // ── conditions ──
    /** `where('status', 'published')`, `where('votes', '>', 100)`, or a group: `where((q) => q.where(…).orWhere(…))`. */
    where<K extends ColumnName<M>>(column: K, value: ValueOf<M, K> | Expression): this
    where<K extends ColumnName<M>>(column: K, operator: Operator, value: ValueOf<M, K> | Expression): this
    where(conditions: (query: Query<M>) => Query<M>): this
    orWhere<K extends ColumnName<M>>(column: K, value: ValueOf<M, K> | Expression): this
    orWhere<K extends ColumnName<M>>(column: K, operator: Operator, value: ValueOf<M, K> | Expression): this
    orWhere(conditions: (query: Query<M>) => Query<M>): this
    whereNot<K extends ColumnName<M>>(column: K, value: ValueOf<M, K> | Expression): this
    whereNot<K extends ColumnName<M>>(column: K, operator: Operator, value: ValueOf<M, K> | Expression): this
    whereNot(conditions: (query: Query<M>) => Query<M>): this
    orWhereNot<K extends ColumnName<M>>(column: K, value: ValueOf<M, K> | Expression): this
    orWhereNot<K extends ColumnName<M>>(column: K, operator: Operator, value: ValueOf<M, K> | Expression): this
    orWhereNot(conditions: (query: Query<M>) => Query<M>): this
    /** An empty array matches no row. */
    whereIn<K extends ColumnName<M>>(column: K, values: readonly ValueOf<M, K>[] | Subqueryable): this
    whereNotIn<K extends ColumnName<M>>(column: K, values: readonly ValueOf<M, K>[] | Subqueryable): this
    orWhereIn<K extends ColumnName<M>>(column: K, values: readonly ValueOf<M, K>[] | Subqueryable): this
    orWhereNotIn<K extends ColumnName<M>>(column: K, values: readonly ValueOf<M, K>[] | Subqueryable): this
    whereNull(column: ColumnName<M>): this
    whereNotNull(column: ColumnName<M>): this
    orWhereNull(column: ColumnName<M>): this
    orWhereNotNull(column: ColumnName<M>): this
    /** Both ends included. */
    whereBetween<K extends ColumnName<M>>(column: K, range: readonly [ValueOf<M, K> | Expression, ValueOf<M, K> | Expression]): this
    whereNotBetween<K extends ColumnName<M>>(column: K, range: readonly [ValueOf<M, K> | Expression, ValueOf<M, K> | Expression]): this
    orWhereBetween<K extends ColumnName<M>>(column: K, range: readonly [ValueOf<M, K> | Expression, ValueOf<M, K> | Expression]): this
    orWhereNotBetween<K extends ColumnName<M>>(column: K, range: readonly [ValueOf<M, K> | Expression, ValueOf<M, K> | Expression]): this
    /** Compares two columns: `whereColumn('updatedAt', '>', 'createdAt')`. */
    whereColumn(first: ColumnName<M>, second: ColumnName<M>): this
    whereColumn(first: ColumnName<M>, operator: Operator, second: ColumnName<M>): this
    orWhereColumn(first: ColumnName<M>, second: ColumnName<M>): this
    orWhereColumn(first: ColumnName<M>, operator: Operator, second: ColumnName<M>): this
    whereDate(column: ColumnName<M>, value: Temporal.PlainDate | string): this
    whereDate(column: ColumnName<M>, operator: Operator, value: Temporal.PlainDate | string): this
    whereYear(column: ColumnName<M>, value: number): this
    whereYear(column: ColumnName<M>, operator: Operator, value: number): this
    whereMonth(column: ColumnName<M>, value: number): this
    whereMonth(column: ColumnName<M>, operator: Operator, value: number): this
    whereDay(column: ColumnName<M>, value: number): this
    whereDay(column: ColumnName<M>, operator: Operator, value: number): this
    whereTime(column: ColumnName<M>, value: Temporal.PlainTime | string): this
    whereTime(column: ColumnName<M>, operator: Operator, value: Temporal.PlainTime | string): this
    wherePast(column: ColumnName<M>): this
    whereFuture(column: ColumnName<M>): this
    whereToday(column: ColumnName<M>): this
    whereLike(column: ColumnName<M>, pattern: string, options?: LikeOptions): this
    whereNotLike(column: ColumnName<M>, pattern: string, options?: LikeOptions): this
    orWhereLike(column: ColumnName<M>, pattern: string, options?: LikeOptions): this
    orWhereNotLike(column: ColumnName<M>, pattern: string, options?: LikeOptions): this
    whereFullText(columns: ColumnName<M> | readonly ColumnName<M>[], terms: string, options?: FullTextOptions): this
    orWhereFullText(columns: ColumnName<M> | readonly ColumnName<M>[], terms: string, options?: FullTextOptions): this
    whereJsonContains(path: JsonPath<M>, value: unknown): this
    whereJsonDoesntContain(path: JsonPath<M>, value: unknown): this
    orWhereJsonContains(path: JsonPath<M>, value: unknown): this
    orWhereJsonDoesntContain(path: JsonPath<M>, value: unknown): this
    whereJsonLength(path: JsonPath<M>, value: number): this
    whereJsonLength(path: JsonPath<M>, operator: Operator, value: number): this
    whereExists(query: Subqueryable): this
    whereNotExists(query: Subqueryable): this
    orWhereExists(query: Subqueryable): this
    orWhereNotExists(query: Subqueryable): this
    whereRaw(condition: Sql): this
    orWhereRaw(condition: Sql): this

    // ── joins: the joined tables' columns are not the model's, so they are database names ──
    join(table: string, first: string, second: string): this
    join(table: string, first: string, operator: Operator, second: string): this
    leftJoin(table: string, first: string, second: string): this
    leftJoin(table: string, first: string, operator: Operator, second: string): this
    crossJoin(table: string): this

    // ── grouping and ordering ──
    groupBy(...columns: ColumnName<M>[]): this
    groupByRaw(expression: Sql): this
    havingRaw(condition: Sql): this
    orHavingRaw(condition: Sql): this
    orderBy(column: ColumnName<M>, direction?: 'asc' | 'desc'): this
    orderByDesc(column: ColumnName<M>): this
    /** Newest first, by `createdAt` unless a column is given. */
    latest(column?: ColumnName<M>): this
    oldest(column?: ColumnName<M>): this
    inRandomOrder(): this
    orderByRaw(expression: Sql): this
    reorder(column?: ColumnName<M>, direction?: 'asc' | 'desc'): this
    limit(count: number): this
    offset(count: number): this
    forPage(page: number, perPage?: number): this

    // ── locks ──
    lockForUpdate(): this
    sharedLock(): this
    skipLocked(): this
    noWait(): this

    // ── relationships ──
    /** Loads relationships with the rows, one query each: `with('user', 'comments.user')`. They join the result type. */
    with<P extends RelationPath<InstanceType<M>>>(...paths: P[]): Query<M, R & LoadedRelations<InstanceType<M>, P>>
    /** Loads one relationship with its query constrained: `with('comments', (comments) => comments.where('approved', true))`. */
    with<K extends RelationName<InstanceType<M>>, Q>(
        name: K,
        constrain: Constraint<InstanceType<M>, K, Q>,
    ): Query<M, R & { readonly [N in K]: RelationValue<InstanceType<M>, K, Q> }>

    // ── conditions on relationships ──
    /** The rows with related rows: `has('comments')`, `has('comments', '>=', 3)`, through a path: `has('comments.user')`. */
    has(path: RelationPath<InstanceType<M>>, operator?: Operator, count?: number): this
    orHas(path: RelationPath<InstanceType<M>>, operator?: Operator, count?: number): this
    /** The rows with related rows that match: `whereHas('comments', (comments) => comments.where('approved', true))`. */
    whereHas<P extends RelationPath<InstanceType<M>>, Q>(
        path: P,
        constrain?: PathConstraint<InstanceType<M>, P, Q>,
        operator?: Operator,
        count?: number,
    ): this
    orWhereHas<P extends RelationPath<InstanceType<M>>, Q>(
        path: P,
        constrain?: PathConstraint<InstanceType<M>, P, Q>,
        operator?: Operator,
        count?: number,
    ): this
    /** The rows without related rows: `doesntHave('comments')`. */
    doesntHave(path: RelationPath<InstanceType<M>>): this
    orDoesntHave(path: RelationPath<InstanceType<M>>): this
    /** The rows without related rows that match. */
    whereDoesntHave<P extends RelationPath<InstanceType<M>>, Q>(path: P, constrain?: PathConstraint<InstanceType<M>, P, Q>): this
    orWhereDoesntHave<P extends RelationPath<InstanceType<M>>, Q>(path: P, constrain?: PathConstraint<InstanceType<M>, P, Q>): this
    /**
     * The rows that belong to these: `whereBelongsTo(user)`. The relationship is the one `belongsTo` pointing at the
     * rows' model; when several do, name it: `whereBelongsTo(user, 'editor')`.
     */
    whereBelongsTo<T extends object>(rows: T | readonly T[], ...name: BelongsToArguments<InstanceType<M>, T>): this
    orWhereBelongsTo<T extends object>(rows: T | readonly T[], ...name: BelongsToArguments<InstanceType<M>, T>): this

    // ── computed columns: each is a subquery, read as a column of the row ──
    /** Adds `<name>Count` to each row: `withCount('comments')` adds `commentsCount`. */
    withCount<K extends ManyRelationName<InstanceType<M>>>(...names: K[]): Query<M, R & Counted<K>>
    withCount<K extends ManyRelationName<InstanceType<M>>, Q>(
        name: K,
        constrain: Constraint<InstanceType<M>, K, Q>,
    ): Query<M, R & Counted<K>>
    /** Adds `<name>Exists`, whether there is a related row: `withExists('tags')` adds `tagsExists`. */
    withExists<K extends RelationName<InstanceType<M>>>(...names: K[]): Query<M, R & Existing<K>>
    withExists<K extends RelationName<InstanceType<M>>, Q>(name: K, constrain: Constraint<InstanceType<M>, K, Q>): Query<M, R & Existing<K>>
    /** Adds the sum of a column of the related rows: `withSum('orders', 'total')` adds `ordersSumTotal`. */
    withSum<K extends ManyRelationName<InstanceType<M>>, C extends NumericColumnName<RelatedModel<InstanceType<M>, K>>, Q = unknown>(
        name: K,
        column: C,
        constrain?: Constraint<InstanceType<M>, K, Q>,
    ): Query<M, R & Summed<K, C>>

    // ── composing ──
    when<V>(value: V, then: (query: this, value: Exclude<V, Falsy>) => this, otherwise?: (query: this, value: V) => this): this
    /** Applies a scope, a function of the query: `scope(published)`, `scope(byAuthor, user.id)`. */
    scope<A extends unknown[]>(scope: (query: Query<M>, ...args: A) => Query<M>, ...args: A): this
    union(query: Subqueryable): this
    unionAll(query: Subqueryable): this
    /** Says that `update()` and `delete()` are meant to change every row. */
    all(): this
    toSql(): CompiledSql

    // ── reading ──
    /** Every matching row. Always an array. */
    get(): Promise<R[]>
    first(): Promise<R | null>
    /** The first matching row; ModelNotFoundError (404) when there is none. */
    firstOrFail(): Promise<R>
    /** The only matching row: ModelNotFoundError when there is none, MultipleRecordsFoundError when there are more. */
    sole(): Promise<R>
    find(id: number | string | bigint): Promise<R | null>
    /** The row with the key; ModelNotFoundError (404) when there is none. */
    findOrFail(id: number | string | bigint): Promise<R>
    findMany(ids: readonly (number | string | bigint)[]): Promise<R[]>
    /**
     * The row a route parameter names, among this query's rows: by the model's route key, or by `column`.
     * ModelNotFoundError (404) when there is none: `user.related('posts').fromRoute(request, 'post')` for another
     * user's post.
     */
    fromRoute<P extends object>(request: { readonly params: P }, name: Extract<keyof P, string>, column?: ColumnName<M>): Promise<R>
    value<K extends ColumnName<M>>(column: K): Promise<ValueOf<M, K> | null>
    pluck<K extends ColumnName<M>>(column: K): Promise<ValueOf<M, K>[]>
    count(column?: ColumnName<M>): Promise<number>
    sum(column: NumericColumnName<M>): Promise<number>
    avg(column: NumericColumnName<M>): Promise<number | null>
    min<K extends ColumnName<M>>(column: K): Promise<ValueOf<M, K> | null>
    max<K extends ColumnName<M>>(column: K): Promise<ValueOf<M, K> | null>
    exists(): Promise<boolean>
    doesntExist(): Promise<boolean>
    /** A page of rows and the total. The page comes from the request's `?page=`, or `options.page`. */
    paginate(perPage?: number, options?: PageOptions): Promise<Paginator<R>>
    /** A page of rows without the total, so without a count query. */
    simplePaginate(perPage?: number, options?: PageOptions): Promise<SimplePaginator<R>>
    /** A page of rows after a position in the query's order (then the key), from the request's `?cursor=`. */
    cursorPaginate(perPage?: number, options?: CursorOptions): Promise<CursorPaginator<R>>
    chunk(size: number, callback: (rows: R[], page: number) => unknown): Promise<boolean>
    chunkById(size: number, callback: (rows: R[], page: number) => unknown, column?: ColumnName<M>): Promise<boolean>
    lazyById(size?: number, column?: ColumnName<M>): AsyncGenerator<R>
    cursor(): AsyncGenerator<R>

    // ── writing every matching row: no hooks ──
    /** Writes the values to every matching row, without hooks. Needs a where clause, or all(). */
    update(values: UpdateValues<M['columns']>): Promise<number>
    increment(column: NumericColumnName<M>, by?: number | bigint, extra?: UpdateValues<M['columns']>): Promise<number>
    decrement(column: NumericColumnName<M>, by?: number | bigint, extra?: UpdateValues<M['columns']>): Promise<number>
    /** Deletes every matching row, without hooks. Needs a where clause, or all(). */
    delete(): Promise<number>
}

/** Functions the framework calls around a model's own writes. They run inside the write's transaction. */
export interface ModelHooks<M extends AnyModel> {
    /** Before an insert: may return changed values, or throw to refuse. */
    creating?(values: CreateValues<M['columns']>): CreateValues<M['columns']> | undefined | Promise<CreateValues<M['columns']> | undefined>
    /** Before a row is updated: may return changed values, or throw to refuse. */
    updating?(
        row: InstanceType<M>,
        values: UpdateValues<M['columns']>,
    ): UpdateValues<M['columns']> | undefined | Promise<UpdateValues<M['columns']> | undefined>
    /** Before a row is deleted: throw to refuse. */
    deleting?(row: InstanceType<M>): unknown
}

declare const modelRow: unique symbol

/**
 * What marks a model row for the wire types in mimarjs/client: `Hidden` names the columns its JSON leaves out. Type only;
 * no row carries it at run time.
 */
export interface HidesColumns<Hidden extends PropertyKey = PropertyKey> {
    readonly [modelRow]: { readonly hidden: Hidden }
}

/** The methods every row has. `this` is the row's own type, with whatever is loaded on it. */
export interface ModelInstance<C extends Columns> extends HidesColumns<HiddenColumn<C>> {
    /**
     * Override to declare the relationships. The framework calls it once at boot, without a row, so it must only
     * return the map: `override relations() { return { user: belongsTo(() => User) } }`.
     */
    relations(): Readonly<Record<string, Relation>>
    /** Writes the given columns, and changes this row to match. Returns this row. */
    update(values: UpdateValues<C>): Promise<this>
    /** Deletes the row. The object stays readable; a later write on it throws ModelNotFoundError. */
    delete(): Promise<void>
    /** `votes = votes + by` in the database; the new value is read back into this row. */
    increment(column: NumericColumn<C>, by?: number | bigint): Promise<this>
    decrement(column: NumericColumn<C>, by?: number | bigint): Promise<this>
    /** Reads the row again into this object, and the relationships loaded on it. */
    refresh(): Promise<this>
    /**
     * Loads relationships onto this row and returns it, typed with them: `const post2 = await post.load('tags')`. The
     * row itself gains them too, but its variable keeps its type: read them through the returned value.
     */
    load<P extends RelationPath<this>>(...paths: P[]): Promise<this & LoadedRelations<this, P>>
    load<K extends RelationName<this>, Q>(
        name: K,
        constrain: Constraint<this, K, Q>,
    ): Promise<this & { readonly [N in K]: RelationValue<this, K, Q> }>
    /**
     * A relationship as a query of the related rows, limited to this row: `post.related('comments').latest().get()`.
     * Through a hasMany or hasOne, `create` makes a row that points at this one; through a belongsToMany, `attach`,
     * `detach`, `sync` and `toggle` change the pivot table.
     */
    related<K extends RelationName<this>>(name: K): RelatedQuery<this, K>
    /** The columns, without hidden ones. */
    toJSON(): Record<string, unknown>
}

type Rest<C extends Columns, A> = Omit<CreateValues<C>, keyof A> & UpdateValues<C>
/** The values still needed to create a row after `attributes`: optional when none are required. */
type RestArgument<C extends Columns, A> = {} extends Rest<C, A> ? [values?: Rest<C, A>] : [values: Rest<C, A>]
/** Columns only: an unknown key in the attributes is an error. */
type OnlyColumns<C extends Columns, A> = A & Record<Exclude<keyof A, keyof C>, never>

/** The static side of a model class made by `Model(table, columns)`. */
export interface ModelStatics<T extends string, C extends Columns> {
    readonly table: T
    readonly columns: C
    /** Dispatched after a row is created, inside a transaction once it commits: `listen(Post.created, ({ model }) => …)`. */
    readonly created: EventDefinition<{ readonly model: Row<C> & ModelInstance<C> }>
    /** Dispatched after a row is updated, with the properties written: `listen(Post.updated, ({ model, changed }) => …)`. */
    readonly updated: EventDefinition<{ readonly model: Row<C> & ModelInstance<C>; readonly changed: readonly (keyof C & string)[] }>
    /** Dispatched after a row is deleted: `listen(Post.deleted, ({ model }) => …)`. */
    readonly deleted: EventDefinition<{ readonly model: Row<C> & ModelInstance<C> }>
    /** The primary key's property. Default `id`. */
    primaryKey: string
    /** The column `route()` and `fromRoute()` use: `static override routeKey = 'slug'`. Default: the primary key. */
    routeKey: string | undefined
    /** Functions run around the model's own writes. Annotate them: `static override hooks: ModelHooks<typeof Post> = {…}`. */
    // biome-ignore lint/suspicious/noExplicitAny: each model narrows it to its own class
    hooks: ModelHooks<any>

    /** A query on the model's table. */
    query<M extends AnyModel>(this: M): Query<M>
    /** A query on another connection than the current one. */
    on<M extends AnyModel>(this: M, connection: string): Query<M>
    find<M extends AnyModel>(this: M, id: number | string | bigint): Promise<InstanceType<M> | null>
    /** The row with the key; ModelNotFoundError (404) when there is none. */
    findOrFail<M extends AnyModel>(this: M, id: number | string | bigint): Promise<InstanceType<M>>
    findMany<M extends AnyModel>(this: M, ids: readonly (number | string | bigint)[]): Promise<InstanceType<M>[]>
    /**
     * The row a route parameter names: `Post.fromRoute(request, 'post')`, by the route key, or `(request, 'post', 'slug')`.
     * ModelNotFoundError (404) when there is none, or when the parameter cannot be a value of the column.
     */
    fromRoute<M extends AnyModel, P extends object>(
        this: M,
        request: { readonly params: P },
        name: Extract<keyof P, string>,
        column?: ColumnName<M>,
    ): Promise<InstanceType<M>>
    /** Every row. For small tables only. */
    all<M extends AnyModel>(this: M): Promise<InstanceType<M>[]>
    /** Loads relationships onto rows already read, one query per relationship: `Post.loadMany(posts, 'user')`. */
    loadMany<M extends AnyModel, T extends InstanceType<M>, P extends RelationPath<T>>(
        this: M,
        rows: readonly T[],
        ...paths: P[]
    ): Promise<(T & LoadedRelations<T, P>)[]>
    /** Inserts a row and returns it. Columns with a database default are read back. */
    create<M extends AnyModel>(this: M, values: CreateValues<M['columns']>): Promise<InstanceType<M>>
    /** Deletes rows by key, one at a time so that hooks run. Returns the number deleted. */
    destroy(ids: readonly (number | string | bigint)[]): Promise<number>
    /** The first row matching `attributes`, or a new one made of `attributes` and `values`, and whether it is new. */
    firstOrCreate<M extends AnyModel, A extends UpdateValues<M['columns']>>(
        this: M,
        attributes: OnlyColumns<M['columns'], A>,
        ...values: RestArgument<M['columns'], A>
    ): Promise<[InstanceType<M>, boolean]>
    /** Updates the first row matching `attributes` with `values`, or creates one of both. */
    updateOrCreate<M extends AnyModel, A extends UpdateValues<M['columns']>>(
        this: M,
        attributes: OnlyColumns<M['columns'], A>,
        ...values: RestArgument<M['columns'], A>
    ): Promise<InstanceType<M>>
    /** Inserts many rows in one statement. No hooks run. Returns the number inserted. */
    insertMany<M extends AnyModel>(this: M, rows: readonly CreateValues<M['columns']>[]): Promise<number>
    /**
     * Inserts the rows, or updates those whose `uniqueBy` columns match an existing row: the columns named in `update`,
     * or every column given except `uniqueBy` and `createdAt`. No hooks run.
     */
    upsert<M extends AnyModel>(
        this: M,
        rows: readonly CreateValues<M['columns']>[],
        uniqueBy: ColumnName<M> | readonly ColumnName<M>[],
        update?: readonly ColumnName<M>[],
    ): Promise<number>
}

/** What `Model(table, columns)` returns: a class to extend. Its instances are the rows. */
export type ModelClass<T extends string, C extends Columns> = ModelStatics<T, C> & (new () => Row<C> & ModelInstance<C>)
