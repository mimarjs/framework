// Relationship declarations, returned from a model's `relations()`: `user: belongsTo(() => User)`. A declaration names
// the related model through a function, so two models can point at each other, and holds the keys when they are not
// the conventional ones.

/**
 * What a relationship helper accepts as the related model: anything with a table. It must not be the full model
 * type, which mentions `relations()`: checking that while the current model's own `relations()` is still being
 * inferred is a circular reference as soon as two models point at each other.
 */
export interface ModelRef {
    readonly table: string
}

/** The keys of a `belongsTo`: `foreignKey` on this model, pointing at `ownerKey` on the related one. */
export interface BelongsToOptions<FK extends string = string> {
    /** The property on this model holding the related row's key. Default `<relationName>Id`. */
    readonly foreignKey?: FK
    /** The property on the related model it matches. Default its primary key. */
    readonly ownerKey?: string
}

/** The keys of a `hasOne` or `hasMany`: `foreignKey` on the related model, pointing at `localKey` on this one. */
export interface HasOptions {
    /** The property on the related model holding this row's key. Default `<thisModel>Id` (`postId` for `Post`). */
    readonly foreignKey?: string
    /** The property on this model it matches. Default the primary key. */
    readonly localKey?: string
}

export interface HasOneOptions extends HasOptions {
    /** One row of many: the latest, the oldest, or the one with the largest value of a column. */
    readonly ofMany?: 'latest' | 'oldest' | { readonly max: string } | { readonly min: string }
}

export interface PivotOptions {
    /** The join table. Default the two tables in alphabetical order: `posts_tags`. */
    readonly table?: string
    /** The join table's column holding this row's key. Default `<thisModel>_id` (`post_id`). */
    readonly foreignKey?: string
    /** The join table's column holding the related row's key. Default `<relatedModel>_id` (`tag_id`). */
    readonly relatedKey?: string
    /** More columns of the join table to read onto `.pivot`. */
    readonly columns?: readonly string[]
    /** The join table has `created_at` and `updated_at`, filled on attach. */
    readonly timestamps?: boolean
}

export interface BelongsToManyOptions {
    readonly pivot?: PivotOptions
}

/** A query of the related model, narrowed: `scope: (comments) => comments.where('approved', true)`. */
// biome-ignore lint/suspicious/noExplicitAny: the related model's query type is not known here without a cycle
type RelationScope = (query: any) => any

export interface BelongsTo<R, FK extends string | undefined = undefined> {
    readonly kind: 'belongsTo'
    readonly related: () => R
    readonly foreignKey: FK
    readonly options: BelongsToOptions & { readonly scope?: RelationScope }
}

export interface HasOne<R> {
    readonly kind: 'hasOne'
    readonly related: () => R
    readonly options: HasOneOptions & { readonly scope?: RelationScope }
}

export interface HasMany<R> {
    readonly kind: 'hasMany'
    readonly related: () => R
    readonly options: HasOptions & { readonly scope?: RelationScope }
}

declare const pivotColumns: unique symbol

/** `P`: the pivot columns read onto each related row's `pivot`. */
export interface BelongsToMany<R, P extends string = never> {
    readonly kind: 'belongsToMany'
    readonly related: () => R
    readonly options: BelongsToManyOptions & { readonly scope?: RelationScope }
    /** The pivot columns, for the type checker only; never set. */
    readonly [pivotColumns]?: P
}

/** Any relationship declaration. */
// biome-ignore lint/suspicious/noExplicitAny: the widest declaration; each model's own relations keep their types
export type Relation = BelongsTo<any, any> | HasOne<any> | HasMany<any> | BelongsToMany<any, any>

export type RelationKind = Relation['kind']

const relationKinds: readonly RelationKind[] = ['belongsTo', 'hasOne', 'hasMany', 'belongsToMany']

/** The model this row belongs to: `user: belongsTo(() => User)` reads `userId` on this model. */
export function belongsTo<R extends ModelRef>(
    related: () => R,
    options?: { readonly ownerKey?: string; readonly scope?: RelationScope },
): BelongsTo<R>
export function belongsTo<R extends ModelRef, const FK extends string>(
    related: () => R,
    options: BelongsToOptions<FK> & { readonly foreignKey: FK; readonly scope?: RelationScope },
): BelongsTo<R, FK>
export function belongsTo(related: () => ModelRef, options: BelongsToOptions & { readonly scope?: RelationScope } = {}): Relation {
    return Object.freeze({ kind: 'belongsTo', related, foreignKey: options.foreignKey, options: Object.freeze({ ...options }) })
}

/** One related row that points at this one: `profile: hasOne(() => Profile)` reads `userId` on profiles. */
export function hasOne<R extends ModelRef>(related: () => R, options: HasOneOptions & { readonly scope?: RelationScope } = {}): HasOne<R> {
    return Object.freeze({ kind: 'hasOne', related, options: Object.freeze({ ...options }) })
}

/** The related rows that point at this one: `comments: hasMany(() => Comment)` reads `postId` on comments. */
export function hasMany<R extends ModelRef>(related: () => R, options: HasOptions & { readonly scope?: RelationScope } = {}): HasMany<R> {
    return Object.freeze({ kind: 'hasMany', related, options: Object.freeze({ ...options }) })
}

/**
 * Rows joined through a pivot table: `tags: belongsToMany(() => Tag)` uses `posts_tags`. Pivot columns named in
 * `pivot.columns` (and `created_at`, `updated_at` with `pivot.timestamps`) are read onto each row's `pivot`.
 */
export function belongsToMany<R extends ModelRef, const C extends string = never, T extends boolean = false>(
    related: () => R,
    options: {
        readonly pivot?: Omit<PivotOptions, 'columns' | 'timestamps'> & { readonly columns?: readonly C[]; readonly timestamps?: T }
        readonly scope?: RelationScope
    } = {},
): BelongsToMany<R, C | (T extends true ? 'created_at' | 'updated_at' : never)> {
    return Object.freeze({
        kind: 'belongsToMany',
        related,
        options: Object.freeze({ ...options, ...(options.pivot ? { pivot: Object.freeze({ ...options.pivot }) } : {}) }),
    })
}

/** Whether a value is a relationship declaration. */
export function isRelation(value: unknown): value is Relation {
    return (
        typeof value === 'object' &&
        value !== null &&
        relationKinds.includes((value as { kind?: RelationKind }).kind as RelationKind) &&
        typeof (value as { related?: unknown }).related === 'function'
    )
}
