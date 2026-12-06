// The feature store conformance suite: every store, built-in or custom, passes the same tests. Each test uses feature
// names of its own, so the suite can run against a store that already holds values.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { describe, test } from 'node:test'
import type { FeatureStore } from '../../feature/index.ts'

export interface FeatureConformanceOptions {
    /** Runs each test's work where the store can reach what it needs, such as inside an application's scope. */
    scope?: <T>(work: () => Promise<T>) => Promise<T>
}

/** Runs the feature store conformance suite: `testFeatureStore('redis', () => new RedisFeatureStore(…))`. */
export function testFeatureStore(
    name: string,
    factory: () => FeatureStore | Promise<FeatureStore>,
    options: FeatureConformanceOptions = {},
): void {
    const run = options.scope ?? (<T>(work: () => Promise<T>) => work())
    const unique = (feature: string) => `${feature}-${randomUUID().slice(0, 8)}`

    describe(`feature store: ${name}`, () => {
        test('get gives back each stored value as it went in, in the order asked, and undefined for none', async () => {
            await run(async () => {
                const store = await factory()
                const dashboard = unique('dashboard')
                const button = unique('button')
                const rich = { color: 'blue', sizes: [1, 2], nested: { on: true }, text: 'ünïcödé ✓', none: null }
                await store.set({ feature: dashboard, scope: 'users|1' }, true)
                await store.set({ feature: button, scope: 'users|1' }, rich)
                await store.set({ feature: button, scope: 'teams|1' }, 'green')
                assert.deepEqual(
                    await store.get([
                        { feature: button, scope: 'users|1' },
                        { feature: dashboard, scope: 'users|1' },
                        { feature: dashboard, scope: 'teams|1' },
                        { feature: button, scope: 'teams|1' },
                        { feature: unique('missing'), scope: 'users|1' },
                    ]),
                    [rich, true, undefined, 'green', undefined],
                )
                assert.deepEqual(await store.get([]), [])
            })
        })

        test('false, zero, an empty string and null are values, not missing ones', async () => {
            await run(async () => {
                const store = await factory()
                const feature = unique('falsy')
                const values = [false, 0, '', null] as const
                for (const [index, value] of values.entries()) await store.set({ feature, scope: `s${index}` }, value)
                assert.deepEqual(await store.get(values.map((_, index) => ({ feature, scope: `s${index}` }))), [...values])
            })
        })

        test('add stores a value only when the key has none, and resolves to the value it holds', async () => {
            await run(async () => {
                const store = await factory()
                const feature = unique('add')
                assert.equal(await store.add({ feature, scope: 'users|1' }, 'blue'), 'blue')
                assert.equal(await store.add({ feature, scope: 'users|1' }, 'green'), 'blue')
                assert.deepEqual(await store.get([{ feature, scope: 'users|1' }]), ['blue'])
                assert.equal(await store.add({ feature, scope: 'users|2' }, false), false)
                assert.equal(await store.add({ feature, scope: 'users|2' }, true), false)
            })
        })

        test('concurrent adds for one key agree on one value', async () => {
            await run(async () => {
                const store = await factory()
                const feature = unique('race')
                const results = await Promise.all(Array.from({ length: 10 }, (_, index) => store.add({ feature, scope: 'users|1' }, index)))
                assert.equal(new Set(results).size, 1, `every add resolved to the same value: ${results.join(', ')}`)
                assert.deepEqual(await store.get([{ feature, scope: 'users|1' }]), [results[0]])
            })
        })

        test('set replaces a value, and a stored value is not changed by changing what was given', async () => {
            await run(async () => {
                const store = await factory()
                const feature = unique('set')
                const value = { color: 'blue' }
                await store.set({ feature, scope: 'users|1' }, value)
                value.color = 'red'
                assert.deepEqual(await store.get([{ feature, scope: 'users|1' }]), [{ color: 'blue' }])
                await store.set({ feature, scope: 'users|1' }, false)
                assert.deepEqual(await store.get([{ feature, scope: 'users|1' }]), [false])
            })
        })

        test('setForAllScopes replaces every stored scope of one feature, and stores none for others', async () => {
            await run(async () => {
                const store = await factory()
                const feature = unique('everyone')
                const other = unique('other')
                await store.set({ feature, scope: 'users|1' }, false)
                await store.set({ feature, scope: 'users|2' }, 'blue')
                await store.set({ feature: other, scope: 'users|1' }, false)
                await store.setForAllScopes(feature, 'green')
                assert.deepEqual(
                    await store.get([
                        { feature, scope: 'users|1' },
                        { feature, scope: 'users|2' },
                        { feature, scope: 'users|3' },
                        { feature: other, scope: 'users|1' },
                    ]),
                    ['green', 'green', undefined, false],
                )
                await store.setForAllScopes(unique('nothing-stored'), true)
            })
        })

        test('delete removes one scope of one feature', async () => {
            await run(async () => {
                const store = await factory()
                const feature = unique('delete')
                await store.set({ feature, scope: 'users|1' }, true)
                await store.set({ feature, scope: 'users|2' }, true)
                await store.delete({ feature, scope: 'users|1' })
                await store.delete({ feature, scope: 'users|9' })
                assert.deepEqual(
                    await store.get([
                        { feature, scope: 'users|1' },
                        { feature, scope: 'users|2' },
                    ]),
                    [undefined, true],
                )
            })
        })

        test('purge removes the features named, keeps those excepted, and counts the values removed', async () => {
            await run(async () => {
                const store = await factory()
                const [a, b, c] = [unique('a'), unique('b'), unique('c')]
                for (const feature of [a, b, c]) {
                    await store.set({ feature, scope: 'users|1' }, true)
                    await store.set({ feature, scope: 'users|2' }, true)
                }
                assert.equal(await store.purge({ only: [a] }), 2)
                assert.equal(await store.purge({ only: [] }), 0)
                assert.equal(await store.purge({ only: [b, c], except: [c] }), 2)
                const left = await store.get([a, b, c].map((feature) => ({ feature, scope: 'users|1' })))
                assert.deepEqual(left, [undefined, undefined, true])
                assert.ok((await store.purge({ except: [] })) >= 2)
                assert.deepEqual(await store.get([{ feature: c, scope: 'users|2' }]), [undefined])
            })
        })
    })
}
