// The `database` feature store on a real database: the feature store conformance suite, the table
// `feature.createTable()` makes, and features decided through it. Run from database.test.ts, so it shares the test
// database with the other suites one after the other.
import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import { DatabaseManager } from 'mimarjs/db'
import { DatabaseFeatureStore, defineFeature, feature } from 'mimarjs/feature'
import { schema } from 'mimarjs/schema'
import { createTestApp, type TestApplication } from 'mimarjs/testing'
import { testFeatureStore } from 'mimarjs/testing/conformance'
import { app as fixture } from '../fixtures/app/bootstrap.ts'

/** The suite on the database `env` points at (DATABASE_URL, or the DB_ variables). */
export function testDatabaseFeatures(name: string, env: Record<string, string>): void {
    describe(`database features: ${name}`, () => {
        let instance: TestApplication
        const connection = () => instance.resolve(DatabaseManager).connection()
        const unit = <T>(work: () => Promise<T>) => instance.app.scope(work)

        before(async () => {
            instance = await createTestApp(fixture, { env: { LOG_CHANNEL: 'null', FEATURE_STORE: 'database', ...env } })
            await unit(async () => {
                await schema.dropIfExists('features')
                await feature.createTable()
            })
        })
        after(async () => {
            await unit(() => schema.dropIfExists('features'))
            await instance.app.close()
        })

        testFeatureStore(`database (${name})`, () => new DatabaseFeatureStore({ connection, table: 'features', clock: instance.clock }), {
            scope: unit,
        })

        test('feature.createTable() makes the table, unique on name and scope', async () => {
            await unit(async () => {
                assert.equal(await schema.hasIndex('features', ['name', 'scope'], 'unique'), true)
                assert.deepEqual((await schema.columns('features')).map((column) => column.name).sort(), [
                    'created_at',
                    'id',
                    'name',
                    'scope',
                    'updated_at',
                    'value',
                ])
            })
        })

        test('a feature decided in one unit of work is read back in the next, with its rich value', async () => {
            let calls = 0
            const plan = defineFeature('database-plan', (tenant: string) => {
                calls += 1
                return { tier: tenant === 'acme' ? 'large' : 'small', seats: [10, 50], note: 'ünïcödé' }
            })
            assert.deepEqual(await unit(() => feature.for('acme').value(plan)), { tier: 'large', seats: [10, 50], note: 'ünïcödé' })
            assert.deepEqual(await unit(() => feature.for('acme').value(plan)), { tier: 'large', seats: [10, 50], note: 'ünïcödé' })
            assert.equal(calls, 1)
            await unit(async () => {
                await feature.for('acme').activate(plan, { tier: 'custom', seats: [], note: '' })
                await feature.purge([plan])
            })
            assert.equal(await unit(() => connection().table('features').where('name', 'database-plan').count()), 0)
        })
    })
}
