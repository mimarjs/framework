// The keys a relationship joins on, with the conventional ones filled in where the declaration names none. The boot
// checks look for them among the columns, and model:show prints them.
import { camel, snake } from '../str/index.ts'
import { displayName, type RuntimeModel } from './model.ts'
import type { Relation } from './relations.ts'

/** `foreignKey` on this model holds the key `ownerKey` of the related one. Both are properties. */
export interface BelongsToKeys {
    readonly kind: 'belongsTo'
    readonly foreignKey: string
    readonly ownerKey: string
}

/** `foreignKey` on the related model holds the key `localKey` of this one. Both are properties. */
export interface HasKeys {
    readonly kind: 'hasOne' | 'hasMany'
    readonly foreignKey: string
    readonly localKey: string
}

/**
 * The pivot table's `foreignKey` column holds this row's `localKey`, and its `relatedKey` column the related row's
 * `relatedKey`. The pivot's keys are column names, the others properties.
 */
export interface BelongsToManyKeys {
    readonly kind: 'belongsToMany'
    readonly localKey: string
    readonly relatedKey: string
    readonly pivot: { readonly table: string; readonly foreignKey: string; readonly relatedKey: string }
}

/** The relationships a through relationship follows, by name, starting from this model. */
export interface ThroughKeys {
    readonly kind: 'hasManyThrough' | 'hasOneThrough'
    readonly through: readonly string[]
}

export type RelationKeys = BelongsToKeys | HasKeys | BelongsToManyKeys | ThroughKeys

/** The keys of the relationship `name` of `model`, which points at `related`. */
export function relationKeys(model: RuntimeModel, name: string, relation: Relation, related: RuntimeModel): RelationKeys {
    switch (relation.kind) {
        case 'belongsTo':
            return {
                kind: 'belongsTo',
                foreignKey: relation.options.foreignKey ?? `${name}Id`,
                ownerKey: relation.options.ownerKey ?? related.primaryKey,
            }
        case 'hasOne':
        case 'hasMany':
            return {
                kind: relation.kind,
                foreignKey: relation.options.foreignKey ?? `${camel(displayName(model))}Id`,
                localKey: relation.options.localKey ?? model.primaryKey,
            }
        case 'hasManyThrough':
        case 'hasOneThrough':
            return { kind: relation.kind, through: relation.through.split('.') }
        case 'belongsToMany': {
            const pivot = relation.options.pivot ?? {}
            return {
                kind: 'belongsToMany',
                localKey: model.primaryKey,
                relatedKey: related.primaryKey,
                pivot: {
                    table: pivot.table ?? [model.table, related.table].sort().join('_'),
                    foreignKey: pivot.foreignKey ?? `${snake(displayName(model))}_id`,
                    relatedKey: pivot.relatedKey ?? `${snake(displayName(related))}_id`,
                },
            }
        }
    }
}
