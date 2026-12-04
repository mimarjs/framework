import { type RuntimeModel } from './model.ts';
import type { Relation } from './relations.ts';
/** `foreignKey` on this model holds the key `ownerKey` of the related one. Both are properties. */
export interface BelongsToKeys {
    readonly kind: 'belongsTo';
    readonly foreignKey: string;
    readonly ownerKey: string;
}
/** `foreignKey` on the related model holds the key `localKey` of this one. Both are properties. */
export interface HasKeys {
    readonly kind: 'hasOne' | 'hasMany';
    readonly foreignKey: string;
    readonly localKey: string;
}
/**
 * The pivot table's `foreignKey` column holds this row's `localKey`, and its `relatedKey` column the related row's
 * `relatedKey`. The pivot's keys are column names, the others properties.
 */
export interface BelongsToManyKeys {
    readonly kind: 'belongsToMany';
    readonly localKey: string;
    readonly relatedKey: string;
    readonly pivot: {
        readonly table: string;
        readonly foreignKey: string;
        readonly relatedKey: string;
    };
}
/** The relationships a through relationship follows, by name, starting from this model. */
export interface ThroughKeys {
    readonly kind: 'hasManyThrough' | 'hasOneThrough';
    readonly through: readonly string[];
}
export type RelationKeys = BelongsToKeys | HasKeys | BelongsToManyKeys | ThroughKeys;
/** The keys of the relationship `name` of `model`, which points at `related`. */
export declare function relationKeys(model: RuntimeModel, name: string, relation: Relation, related: RuntimeModel): RelationKeys;
