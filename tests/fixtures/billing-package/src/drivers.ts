import { type CacheStoreFactory, MemoryCacheStore } from 'mimarjs/cache'

/** A cache store the package brings. A real one would talk to its service; this one keeps entries in memory. */
export class BillingCacheStore extends MemoryCacheStore {}

/** Registered with app.cache().extend('billing', billingCacheStore), and tested with the cache store conformance suite. */
export const billingCacheStore: CacheStoreFactory = (context) => new BillingCacheStore(context.clock)
