import type { Provider } from 'mimarjs'
import type { CacheStoreFactory } from 'mimarjs/cache'
import type { DriverFactory } from 'mimarjs/db'

/** What the packages guide's samples import from `../src/index.ts`, as a package's own source would export it. */
export declare const BillingServiceProvider: Provider
export declare const dynamoCacheStore: CacheStoreFactory
export declare const libsqlDriver: DriverFactory
