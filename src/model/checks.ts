// What boot checks about the models, without a database: the class declares nothing a row would lack (getters,
// setters, a constructor, fields), `relations()` only returns its map, relationships find their keys, and no two models
// share a table. Each problem is reported with the others at startup.
import { camel } from '../str/index.ts'
import { relationKeys } from './keys.ts'
import { displayName, infoOf, isModel, ModelBase, probeKey, type RuntimeModel, relationsOf, rowMethods } from './model.ts'
import { throughSteps } from './query.ts'
import type { BelongsToManyOptions, Relation } from './relations.ts'

/** A model and where it was found, for messages. */
export interface FoundModel {
    readonly model: RuntimeModel
    /** `app/models/post.ts`. */
    readonly source: string
}

const declaration = (name: string, relation: Relation) =>
    `${name}: ${relation.kind}(() => ${(() => {
        try {
            const related = relation.related() as unknown as RuntimeModel
            return isModel(related) ? displayName(related) : '…'
        } catch {
            return '…'
        }
    })()})`

/** Problems with one model class's own declaration. */
function checkClass(model: RuntimeModel): string[] {
    const name = displayName(model)
    const problems: string[] = []
    for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(model.prototype))) {
        if (descriptor.get !== undefined) {
            problems.push(
                `${name} declares a getter \`${key}\`. Getters are not sent to the browser, so page types would be wrong. Make it a method: ${key}() { ... }`,
            )
        } else if (descriptor.set !== undefined) {
            problems.push(
                `${name} declares a setter \`${key}\`. A row changes through update(): ${camel(name)}.update({ ${key} }). Remove the setter.`,
            )
        }
    }
    let staticRelations = false
    for (let current: unknown = model; current !== ModelBase && typeof current === 'function'; current = Object.getPrototypeOf(current)) {
        if (Object.hasOwn(current, 'relations')) staticRelations = true
    }
    if (staticRelations) {
        problems.push(
            `${name} has a static \`relations\`. Relationships are declared in an instance method: override relations() { return { user: belongsTo(() => User) } }`,
        )
    }
    const source = Function.prototype.toString.call(model)
    if (/^class\b/.test(source) && /[\s;{}]constructor\s*\(/.test(source)) {
        problems.push(
            `${name} declares a constructor. Rows are made by the framework without calling it, so it would never run. Remove it; compute values in methods.`,
        )
    } else if (/^class\b/.test(source)) {
        // Field initializers run in the constructor: build one row the normal way and look for own properties.
        Object.defineProperty(model, probeKey, { value: true, configurable: true })
        try {
            const fields = Object.getOwnPropertyNames(new model())
            if (fields.length > 0) {
                problems.push(
                    `${name} declares the field${fields.length > 1 ? 's' : ''} ${fields.map((field) => `\`${field}\``).join(', ')}. Rows are made without running field initializers, so ${fields.length > 1 ? 'they' : 'it'} would be missing on every row. Use a method instead, or a column for stored values.`,
                )
            }
        } catch {
            problems.push(
                `${name} could not be checked: constructing it for the check failed. A model declares no constructor and no fields.`,
            )
        } finally {
            delete (model as unknown as Record<symbol, unknown>)[probeKey]
        }
    }
    // Private members are installed by the constructor too: a row would throw on reaching one.
    const privates = source
        .split('\n')
        .map((line) => /^\s*(?:async\s+|get\s+|set\s+|\*\s*)?(#[A-Za-z_$][\w$]*)/.exec(line)?.[1])
        .filter((member) => member !== undefined)
    if (privates.length > 0) {
        problems.push(
            `${name} declares the private member${privates.length > 1 ? 's' : ''} ${privates.join(', ')}. Rows are made without the constructor, which installs private members, so using ${privates.length > 1 ? 'them' : 'it'} on a row would throw. Use an ordinary method.`,
        )
    }
    return problems
}

/** Problems with a model's relationships. */
function checkRelations(model: RuntimeModel): string[] {
    const name = displayName(model)
    let relations: Readonly<Record<string, Relation>>
    try {
        relations = relationsOf(model)
    } catch (error) {
        if (error instanceof TypeError) {
            return [
                `${name}.relations() reads \`this\`. It is called once at boot, without a row, so it must only return the map: relations() { return { user: belongsTo(() => User) } }`,
            ]
        }
        return [(error as Error).message]
    }
    const info = infoOf(model)
    const columns = info.meta.columns.map((column) => column.property)
    const problems: string[] = []
    for (const [relationName, relation] of Object.entries(relations)) {
        const declared = `${name}.relations() declares ${declaration(relationName, relation)}`
        if (columns.includes(relationName)) {
            problems.push(`${declared}, and ${relationName} is also a column of ${name}. Rename the relationship.`)
            continue
        }
        if (rowMethods.includes(relationName) || typeof (model.prototype as Record<string, unknown>)[relationName] === 'function') {
            problems.push(`${declared}, and ${relationName} is also a method of ${name}. Rename one of them.`)
            continue
        }
        let related: RuntimeModel
        try {
            related = relation.related() as unknown as RuntimeModel
        } catch (error) {
            problems.push(`${declared}, and its function failed: ${(error as Error).message}`)
            continue
        }
        if (!isModel(related)) {
            problems.push(`${name}.relations() declares ${relationName}, and its function does not return a model class.`)
            continue
        }
        const relatedName = displayName(related)
        const relatedColumns = infoOf(related).meta.columns.map((column) => column.property)
        const missing = (key: string, on: string, list: readonly string[], option: string) =>
            `${declared}, which reads ${key} on ${on}, and ${on} has no such column. Its columns are: ${list.join(', ')}. Declare ${key} on ${on}, or name the key: ${relation.kind}(() => ${relatedName}, { ${option}: '…' }).`
        const keys = relationKeys(model, relationName, relation, related)
        switch (keys.kind) {
            case 'belongsTo':
                if (!columns.includes(keys.foreignKey)) problems.push(missing(keys.foreignKey, name, columns, 'foreignKey'))
                if (!relatedColumns.includes(keys.ownerKey)) problems.push(missing(keys.ownerKey, relatedName, relatedColumns, 'ownerKey'))
                break
            case 'hasOne':
            case 'hasMany':
                if (!relatedColumns.includes(keys.foreignKey))
                    problems.push(missing(keys.foreignKey, relatedName, relatedColumns, 'foreignKey'))
                if (!columns.includes(keys.localKey)) problems.push(missing(keys.localKey, name, columns, 'localKey'))
                break
            case 'hasManyThrough':
            case 'hasOneThrough':
                try {
                    throughSteps(info, info.relation(relationName))
                } catch (error) {
                    problems.push((error as Error).message)
                }
                break
            case 'belongsToMany': {
                const pivot = (relation.options as BelongsToManyOptions).pivot ?? {}
                if (related.table === model.table && (pivot.foreignKey === undefined || pivot.relatedKey === undefined)) {
                    problems.push(
                        `${declared}, which joins ${model.table} to itself, so the pivot table's keys cannot be derived. Name them: belongsToMany(() => ${relatedName}, { pivot: { table: '…', foreignKey: '…', relatedKey: '…' } }).`,
                    )
                }
                break
            }
        }
    }
    return problems
}

/** Every problem with the models, in the order they were found. */
export function checkModels(found: readonly FoundModel[]): string[] {
    const problems: string[] = []
    const tables = new Map<string, FoundModel>()
    for (const entry of found) {
        const { model } = entry
        const name = displayName(model)
        problems.push(...checkClass(model))
        const info = infoOf(model)
        const key = info.meta.byProperty.get(model.primaryKey)
        if (key === undefined) {
            problems.push(
                `${name} has no column for its primary key "${model.primaryKey}". Declare it (id: column.id()), or name another key: static override primaryKey = 'uuid'.`,
            )
        } else if (key.options.hidden) {
            problems.push(`${name} hides its primary key ${model.primaryKey}. The key names the row in URLs and forms: remove .hidden().`)
        }
        problems.push(...checkRelations(model))
        const earlier = tables.get(model.table)
        if (earlier !== undefined) {
            problems.push(
                `Two models declare the table "${model.table}": ${displayName(earlier.model)} (${earlier.source}) and ${name} (${entry.source}). A table has one model.`,
            )
        } else tables.set(model.table, entry)
    }
    return problems
}
