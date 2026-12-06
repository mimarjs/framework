// The `database` feature store: one row per feature and scope in the `features` table, made by
// `feature.createTable()` in a migration. The unique index on name and scope makes a scope's first value the only one:
// of two processes deciding it at once, the second insert is ignored and both read the first.
import { ConfigRepository } from '../config/index.ts'
import type { DatabaseConnection } from '../db/index.ts'
import type { Blueprint } from '../schema/index.ts'
import { schema } from '../schema/index.ts'
import { currentApplication } from '../scope/index.ts'
import type { Clock } from '../support/index.ts'
import type { FeatureValue } from './feature.ts'
import type { FeatureKey, FeaturePurge, FeatureStore } from './store.ts'

export interface DatabaseFeatureStoreOptions {
    /** The connection to use, looked up on every call. */
    readonly connection: () => DatabaseConnection
    readonly table: string
    readonly clock: Clock
}

interface FeatureRow {
    name: string
    scope: string
    value: string
}

/** The columns of the `features` table. */
export function featureColumns(table: Blueprint): void {
    table.id()
    table.string('name')
    table.string('scope')
    table.text('value')
    table.timestamps()
    table.unique(['name', 'scope'])
}

/**
 * Makes the table of the `database` store (DB_FEATURE_TABLE, `features` by default) on DB_FEATURE_CONNECTION, or on
 * the migration's connection when that is unset. Call it in a migration: `await feature.createTable()`.
 */
export async function createFeatureTable(): Promise<void> {
    const { connection, table } = currentApplication('feature.createTable()').resolve(ConfigRepository).framework.feature
    const builder = connection === null ? schema : schema.connection(connection)
    await builder.create(table, featureColumns)
}

const pairKey = (feature: string, scope: string) => `${feature}\u0000${scope}`

export class DatabaseFeatureStore implements FeatureStore {
    readonly #connection: () => DatabaseConnection
    readonly #table: string
    readonly #clock: Clock

    constructor(options: DatabaseFeatureStoreOptions) {
        this.#connection = options.connection
        this.#table = options.table
        this.#clock = options.clock
    }

    #rows() {
        return this.#connection().table<FeatureRow>(this.#table)
    }

    async get(keys: readonly FeatureKey[]): Promise<readonly (FeatureValue | undefined)[]> {
        if (keys.length === 0) return []
        const features = [...new Set(keys.map((key) => key.feature))]
        const scopes = [...new Set(keys.map((key) => key.scope))]
        const rows = await this.#rows().select('name', 'scope', 'value').whereIn('name', features).whereIn('scope', scopes).get()
        // The query may return pairs that were not asked for (another feature's scope); only the asked-for ones count.
        const values = new Map(rows.map((row) => [pairKey(String(row.name), String(row.scope)), String(row.value)]))
        return keys.map((key) => {
            const value = values.get(pairKey(key.feature, key.scope))
            return value === undefined ? undefined : (JSON.parse(value) as FeatureValue)
        })
    }

    async add(key: FeatureKey, value: FeatureValue): Promise<FeatureValue> {
        const now = this.#clock.now()
        await this.#rows().insertOrIgnore({
            name: key.feature,
            scope: key.scope,
            value: JSON.stringify(value),
            created_at: now,
            updated_at: now,
        })
        const [stored] = await this.get([key])
        return stored === undefined ? value : stored
    }

    async set(key: FeatureKey, value: FeatureValue): Promise<void> {
        const now = this.#clock.now()
        await this.#rows().upsert(
            { name: key.feature, scope: key.scope, value: JSON.stringify(value), created_at: now, updated_at: now },
            ['name', 'scope'],
            ['value', 'updated_at'],
        )
    }

    async setForAllScopes(feature: string, value: FeatureValue): Promise<void> {
        await this.#rows()
            .where('name', feature)
            .update({ value: JSON.stringify(value), updated_at: this.#clock.now() })
    }

    async delete(key: FeatureKey): Promise<void> {
        await this.#rows().where('name', key.feature).where('scope', key.scope).delete()
    }

    async purge(purge: FeaturePurge): Promise<number> {
        if (purge.only !== undefined && purge.only.length === 0) return 0
        let query = this.#rows()
        if (purge.only !== undefined) query = query.whereIn('name', [...purge.only])
        if (purge.except !== undefined && purge.except.length > 0) query = query.whereNotIn('name', [...purge.except])
        if (purge.only === undefined && (purge.except ?? []).length === 0) query = query.all()
        return query.delete()
    }
}
