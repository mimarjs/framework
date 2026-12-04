/**
 * What a relationship helper accepts as the related model: anything with a table. It must not be the full model
 * type, which mentions `relations()`: checking that while the current model's own `relations()` is still being
 * inferred is a circular reference as soon as two models point at each other.
 */
export interface ModelRef {
    readonly table: string;
}
/** The keys of a `belongsTo`: `foreignKey` on this model, pointing at `ownerKey` on the related one. */
export interface BelongsToOptions<FK extends string = string> {
    /** The property on this model holding the related row's key. Default `<relationName>Id`. */
    readonly foreignKey?: FK;
    /** The property on the related model it matches. Default its primary key. */
    readonly ownerKey?: string;
}
/** The keys of a `hasOne` or `hasMany`: `foreignKey` on the related model, pointing at `localKey` on this one. */
export interface HasOptions<FK extends string = string> {
    /** The property on the related model holding this row's key. Default `<thisModel>Id` (`postId` for `Post`). */
    readonly foreignKey?: FK;
    /** The property on this model it matches. Default the primary key. */
    readonly localKey?: string;
}
export interface HasOneOptions<FK extends string = string> extends HasOptions<FK> {
    /** One row of many: the latest, the oldest, or the one with the largest value of a column. */
    readonly ofMany?: 'latest' | 'oldest' | {
        readonly max: string;
    } | {
        readonly min: string;
    };
}
export interface PivotOptions {
    /** The join table. Default the two tables in alphabetical order: `posts_tags`. */
    readonly table?: string;
    /** The join table's column holding this row's key. Default `<thisModel>_id` (`post_id`). */
    readonly foreignKey?: string;
    /** The join table's column holding the related row's key. Default `<relatedModel>_id` (`tag_id`). */
    readonly relatedKey?: string;
    /** More columns of the join table to read onto `.pivot`. */
    readonly columns?: readonly string[];
    /** The join table has `created_at` and `updated_at`, filled on attach. */
    readonly timestamps?: boolean;
}
export interface BelongsToManyOptions {
    readonly pivot?: PivotOptions;
}
/** A query of the related model, narrowed: `scope: (comments) => comments.where('approved', true)`. */
type RelationScope = (query: any) => any;
export interface BelongsTo<R, FK extends string | undefined = undefined> {
    readonly kind: 'belongsTo';
    readonly related: () => R;
    readonly foreignKey: FK;
    readonly options: BelongsToOptions & {
        readonly scope?: RelationScope;
    };
}
/** `FK`: the foreign key, when the declaration names it. */
export interface HasOne<R, FK extends string | undefined = undefined> {
    readonly kind: 'hasOne';
    readonly related: () => R;
    readonly foreignKey: FK;
    readonly options: HasOneOptions & {
        readonly scope?: RelationScope;
    };
}
/** `FK`: the foreign key, when the declaration names it. */
export interface HasMany<R, FK extends string | undefined = undefined> {
    readonly kind: 'hasMany';
    readonly related: () => R;
    readonly foreignKey: FK;
    readonly options: HasOptions & {
        readonly scope?: RelationScope;
    };
}
declare const pivotColumns: unique symbol;
/** `P`: the pivot columns read onto each related row's `pivot`. */
export interface BelongsToMany<R, P extends string = never> {
    readonly kind: 'belongsToMany';
    readonly related: () => R;
    readonly options: BelongsToManyOptions & {
        readonly scope?: RelationScope;
    };
    /** The pivot columns, for the type checker only; never set. */
    readonly [pivotColumns]?: P;
}
/** The rows reached by following relationships the model declares. */
export interface HasManyThrough<R> {
    readonly kind: 'hasManyThrough';
    readonly related: () => R;
    /** The relationships it follows, from this model: `'environments.deployments'`. */
    readonly through: string;
    readonly options: {
        readonly scope?: RelationScope;
    };
}
/** The one row reached by following relationships the model declares. */
export interface HasOneThrough<R> {
    readonly kind: 'hasOneThrough';
    readonly related: () => R;
    /** The relationships it follows, from this model: `'post.user'`. */
    readonly through: string;
    readonly options: {
        readonly scope?: RelationScope;
    };
}
type Wide = any;
/** Any relationship declaration. */
export type Relation = BelongsTo<Wide, Wide> | HasOne<Wide, Wide> | HasMany<Wide, Wide> | BelongsToMany<Wide, Wide> | HasManyThrough<Wide> | HasOneThrough<Wide>;
export type RelationKind = Relation['kind'];
/** The model this row belongs to: `user: belongsTo(() => User)` reads `userId` on this model. */
export declare function belongsTo<R extends ModelRef>(related: () => R, options?: {
    readonly ownerKey?: string;
    readonly scope?: RelationScope;
}): BelongsTo<R>;
export declare function belongsTo<R extends ModelRef, const FK extends string>(related: () => R, options: BelongsToOptions<FK> & {
    readonly foreignKey: FK;
    readonly scope?: RelationScope;
}): BelongsTo<R, FK>;
/** One related row that points at this one: `profile: hasOne(() => Profile)` reads `userId` on profiles. */
export declare function hasOne<R extends ModelRef>(related: () => R, options?: Omit<HasOneOptions, 'foreignKey'> & {
    readonly scope?: RelationScope;
}): HasOne<R>;
export declare function hasOne<R extends ModelRef, const FK extends string>(related: () => R, options: HasOneOptions<FK> & {
    readonly foreignKey: FK;
    readonly scope?: RelationScope;
}): HasOne<R, FK>;
/** The related rows that point at this one: `comments: hasMany(() => Comment)` reads `postId` on comments. */
export declare function hasMany<R extends ModelRef>(related: () => R, options?: Omit<HasOptions, 'foreignKey'> & {
    readonly scope?: RelationScope;
}): HasMany<R>;
export declare function hasMany<R extends ModelRef, const FK extends string>(related: () => R, options: HasOptions<FK> & {
    readonly foreignKey: FK;
    readonly scope?: RelationScope;
}): HasMany<R, FK>;
/**
 * Rows joined through a pivot table: `tags: belongsToMany(() => Tag)` uses `posts_tags`. Pivot columns named in
 * `pivot.columns` (and `created_at`, `updated_at` with `pivot.timestamps`) are read onto each row's `pivot`.
 */
export declare function belongsToMany<R extends ModelRef, const C extends string = never, T extends boolean = false>(related: () => R, options?: {
    readonly pivot?: Omit<PivotOptions, 'columns' | 'timestamps'> & {
        readonly columns?: readonly C[];
        readonly timestamps?: T;
    };
    readonly scope?: RelationScope;
}): BelongsToMany<R, C | (T extends true ? 'created_at' | 'updated_at' : never)>;
/**
 * The rows reached by following relationships this model declares, two or three deep:
 * `deployments: hasManyThrough(() => Deployment, 'environments.deployments')` reads the deployments of each of the
 * project's environments. Each relationship's own scope applies on the way.
 */
export declare function hasManyThrough<R extends ModelRef>(related: () => R, through: string, options?: {
    readonly scope?: RelationScope;
}): HasManyThrough<R>;
/** The one row reached by following relationships this model declares: `author: hasOneThrough(() => User, 'post.user')`. */
export declare function hasOneThrough<R extends ModelRef>(related: () => R, through: string, options?: {
    readonly scope?: RelationScope;
}): HasOneThrough<R>;
/** Whether a value is a relationship declaration. */
export declare function isRelation(value: unknown): value is Relation;
export {};
