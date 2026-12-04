import { MimarError } from '../errors/index.ts';
import { type AnyModel, type CreateValues, type RelatedModel, type RelationKind, type RuntimeModel, type UpdateValues } from '../model/index.ts';
import { Faker } from './fake.ts';
declare const factoryBrand: unique symbol;
/** Thrown for a factory that cannot be built or used as written. */
export declare class FactoryError extends MimarError {
    constructor(message: string);
}
type RelationsOf<I> = I extends {
    relations(): infer R;
} ? R : {};
/** The names of a row's relationships of the given kinds. */
type NamesOfKind<I, K extends RelationKind> = string extends keyof RelationsOf<I> ? never : {
    [N in keyof RelationsOf<I>]: RelationsOf<I>[N] extends {
        readonly kind: K;
    } ? N : never;
}[keyof RelationsOf<I>] & string;
/** The foreign keys of a row's `belongsTo` relationships: the named one, or `<name>Id`. */
type BelongsToForeignKey<I> = string extends keyof RelationsOf<I> ? never : {
    [N in keyof RelationsOf<I>]: RelationsOf<I>[N] extends {
        readonly kind: 'belongsTo';
        readonly foreignKey: infer FK;
    } ? FK extends string ? FK : `${N & string}Id` : never;
}[keyof RelationsOf<I>];
type Simplify<T> = {
    [K in keyof T]: T[K];
} & {};
type Optional<T, K extends PropertyKey> = Simplify<Omit<T, K> & Partial<Pick<T, Extract<keyof T, K>>>>;
/**
 * What a factory's definition returns: the values `create` needs, except the foreign keys of `belongsTo`
 * relationships, which a parent fills.
 */
export type FactoryValues<M extends AnyModel> = Optional<CreateValues<M['columns']>, BelongsToForeignKey<InstanceType<M>>>;
/** Values over the definition's: a state, a sequence step, or what `create()` and `make()` are given. */
export type FactoryOverrides<M extends AnyModel> = UpdateValues<M['columns']>;
/** Refuses a definition that returns a key the model has no column for, naming it in the error. */
type NoUnknownColumns<R, V> = [Exclude<keyof R, keyof V>] extends [never] ? unknown : {
    readonly [K in Exclude<keyof R, keyof V> & string as `${K} is not a column of the model`]: never;
};
type Row<M extends AnyModel> = InstanceType<M>;
type Related<M extends AnyModel, N extends string> = RelatedModel<InstanceType<M>, N>;
/** A model's factory. Each method returns a new factory; `Many` is true after `count()`. */
export interface Factory<M extends AnyModel, Many extends boolean = false> {
    readonly [factoryBrand]: true;
    readonly model: M;
    /** Values over the definition's, or a function of the generator and the row's index: `state({ publishedAt: null })`. */
    state(values: FactoryOverrides<M> | ((fake: Faker, index: number) => FactoryOverrides<M>)): Factory<M, Many>;
    /** Makes `n` rows: `create()` then returns an array. */
    count(n: number): Factory<M, true>;
    /** Values that change with each row: a function of its index (from 0), or values used in turn. */
    sequence(next: (index: number, fake: Faker) => FactoryOverrides<M>): Factory<M, Many>;
    sequence(...values: readonly FactoryOverrides<M>[]): Factory<M, Many>;
    /** The parent of a `belongsTo`: a row, or a factory that makes one parent for all the rows. */
    for<N extends NamesOfKind<Row<M>, 'belongsTo'>>(name: N, parent: Factory<Related<M, N>> | Row<Related<M, N>>): Factory<M, Many>;
    /** Children through a `hasMany` or `hasOne`, made for each row: `has('comments', comments.count(3))`. */
    has<N extends NamesOfKind<Row<M>, 'hasMany' | 'hasOne'>>(name: N, children: Factory<Related<M, N>, boolean>): Factory<M, Many>;
    /** Rows linked through a `belongsToMany`: made by a factory for each row, or given. Pivot values optional. */
    attach<N extends NamesOfKind<Row<M>, 'belongsToMany'>>(name: N, related: Factory<Related<M, N>, boolean> | Row<Related<M, N>> | readonly Row<Related<M, N>>[], pivot?: Readonly<Record<string, unknown>>): Factory<M, Many>;
    /** Rows to use as the parents of every `belongsTo` to their model, here and in the factories this one uses. */
    recycle(rows: object | readonly object[]): Factory<M, Many>;
    /** The values a row would be created with, without inserting anything (no parents are made). */
    make(overrides?: FactoryOverrides<M>): Many extends true ? FactoryValues<M>[] : FactoryValues<M>;
    /** Inserts the rows (and the parents and children they need) and returns them. */
    create(overrides?: FactoryOverrides<M>): Promise<Many extends true ? Row<M>[] : Row<M>>;
}
/** Any factory, as code that takes one without knowing its model sees it. */
export type AnyFactory = Factory<any, boolean>;
/** The factories an application registered: one per model, by being exported from database/factories/. */
export declare class FactoryRegistry {
    #private;
    /** Registers a factory made by `defineFactory`. Returns a problem message when its model already has one. */
    add(factory: AnyFactory, source: string): string | null;
    /** The registered factory of a model. */
    for<M extends AnyModel>(model: M): Factory<M> | undefined;
    /** Every registered factory, with where it was found. */
    all(): readonly {
        readonly model: RuntimeModel;
        readonly source: string;
    }[];
}
/** The generator of the current run: the application's (seeded with FAKER_SEED), or a new one outside an application. */
export declare function currentFaker(): Faker;
/** Whether a value is a factory. */
export declare function isFactory(value: unknown): value is AnyFactory;
/** Whether a value is a factory made by `defineFactory` itself, which registers for its model. */
export declare function isRootFactory(value: unknown): value is AnyFactory;
/**
 * A model's factory: the values of a fake row, from the generator. Export it from a file in database/factories/ to
 * register it, so that rows of other models that belong to this one get a parent made by it.
 */
export declare function defineFactory<M extends AnyModel, F extends (fake: Faker) => FactoryValues<M>>(model: M, definition: F & NoUnknownColumns<ReturnType<F>, FactoryValues<M>>): Factory<M>;
export {};
