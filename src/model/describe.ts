// What model:show prints about a model: its table and primary key, each column with its type and modifiers, each
// relationship with the columns it joins on, and the hooks it declares. Plain data, so --json can write it as it is.
import { snake } from '../str/index.ts'
import type { ColumnOptions } from './columns.ts'
import { relationKeys } from './keys.ts'
import { displayName, infoOf, isModel, type RuntimeModel, relationsOf } from './model.ts'
import type { RelationKind } from './relations.ts'

export interface ColumnDescription {
    /** `publishedAt`. */
    readonly property: string
    /** `published_at`. */
    readonly column: string
    /** The declaration's kind, with its arguments: `string`, `enum(draft, published)`, `vector(1536)`. */
    readonly type: string
    readonly nullable: boolean
    /** The database fills the column when `create` leaves it out. */
    readonly default: boolean
    readonly hidden: boolean
    /** What the framework fills: `uuid`, `ulid`, `createdAt` or `updatedAt`. */
    readonly generated: string | null
}

export interface RelationDescription {
    readonly name: string
    readonly kind: RelationKind
    /** The related model: `User`. */
    readonly related: string
    /** The join, in table and column names: `posts.user_id = users.id`; for a through relationship, its path. */
    readonly keys: string
}

export interface ModelDescription {
    readonly name: string
    readonly table: string
    readonly primaryKey: string
    readonly columns: readonly ColumnDescription[]
    readonly relations: readonly RelationDescription[]
    /** The hooks the model declares, of `creating`, `updating` and `deleting`. */
    readonly hooks: readonly string[]
}

function typeOf(options: ColumnOptions): string {
    switch (options.kind) {
        case 'enum':
            return `enum(${(options.values ?? []).join(', ')})`
        case 'vector':
            return `vector(${options.dimensions})`
        case 'bigint':
            return options.asBigInt ? 'bigint (as bigint)' : 'bigint'
        default:
            return options.kind
    }
}

/** A property's column, qualified by its table: `posts.user_id`. */
function qualified(model: RuntimeModel, property: string): string {
    return `${model.table}.${infoOf(model).meta.byProperty.get(property)?.name ?? snake(property)}`
}

/** A model as model:show prints it. Its relationships are read as declared; the boot checks have validated them. */
export function describeModel(model: RuntimeModel): ModelDescription {
    const meta = infoOf(model).meta
    const relations: RelationDescription[] = []
    for (const [name, relation] of Object.entries(relationsOf(model))) {
        const related = relation.related() as unknown as RuntimeModel
        if (!isModel(related)) continue
        const keys = relationKeys(model, name, relation, related)
        const join =
            keys.kind === 'belongsTo'
                ? `${qualified(model, keys.foreignKey)} = ${qualified(related, keys.ownerKey)}`
                : keys.kind === 'belongsToMany'
                  ? `${qualified(model, keys.localKey)} = ${keys.pivot.table}.${keys.pivot.foreignKey}, ${keys.pivot.table}.${keys.pivot.relatedKey} = ${qualified(related, keys.relatedKey)}`
                  : 'through' in keys
                    ? `through ${keys.through.join('.')}`
                    : `${qualified(related, keys.foreignKey)} = ${qualified(model, keys.localKey)}`
        relations.push({ name, kind: relation.kind, related: displayName(related), keys: join })
    }
    return {
        name: displayName(model),
        table: model.table,
        primaryKey: model.primaryKey,
        columns: meta.columns.map((column) => ({
            property: column.property,
            column: column.name,
            type: typeOf(column.options),
            nullable: column.options.nullable,
            default: column.options.hasDefault,
            hidden: column.options.hidden,
            generated: column.options.generated ?? null,
        })),
        relations,
        hooks: (['creating', 'updating', 'deleting'] as const).filter((hook) => typeof model.hooks?.[hook] === 'function'),
    }
}
