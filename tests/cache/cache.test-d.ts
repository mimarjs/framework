// The cache's types: what get(), remember() and flexible() return, the durations they take, and the registrar's stores.
import type { Cache, CacheStoreFactory } from '../../src/cache/index.ts'
import { cache } from '../../src/cache/index.ts'
import type { Registrar } from '../../src/foundation/provider.ts'
import { assertTrue, type Equal } from '../../src/support/index.ts'

interface Rates {
    usd: number
}

async function check(store: Cache, registrar: Registrar, factory: CacheStoreFactory) {
    // get() is null when the key holds nothing; the type parameter says what it holds otherwise.
    const rates = await cache.get<Rates>('rates')
    assertTrue<Equal<typeof rates, Rates | null>>()
    const unknown = await store.get('anything')
    assertTrue<Equal<typeof unknown, unknown>>()

    // remember() and flexible() return what compute returns, awaited.
    const remembered = await cache.remember('rates', '10 minutes', async () => ({ usd: 1 }))
    assertTrue<Equal<typeof remembered, { usd: number }>>()
    const flexible = await store.flexible('count', ['1 minute', '5 minutes'], () => 3)
    assertTrue<Equal<typeof flexible, number>>()

    const many = await cache.many<number>(['a', 'b'])
    assertTrue<Equal<typeof many, Record<string, number | null>>>()

    // A lock's block() returns what its work returns, or true without work.
    const lock = cache.lock('job', '30s')
    const ran = await lock.block('5s', async () => 'done' as const)
    assertTrue<Equal<typeof ran, 'done'>>()
    const held = await lock.block('5s')
    assertTrue<Equal<typeof held, true>>()
    const got = await lock.get(() => 1)
    assertTrue<Equal<typeof got, number | false>>()

    // @ts-expect-error — a duration is a string with a unit or a Temporal.Duration, not a number
    await cache.put('rates', { usd: 1 }, 600)
    // @ts-expect-error — the durations of flexible() are a pair
    await cache.flexible('rates', ['1 minute'], () => 1)

    registrar.cache().extend('dynamo', factory)
}

export { check }
