// The built-in cache stores that need no server, through the conformance suite. The database store runs in
// tests/integration/database.test.ts, on every database, and the redis store in tests/integration/redis.test.ts.
import { join } from 'node:path'
import { FileCacheStore, MemoryCacheStore } from 'mimarjs/cache'
import { testCacheStore } from 'mimarjs/testing/conformance'

testCacheStore('memory', (context) => new MemoryCacheStore(context.clock), { shared: false })
testCacheStore('file', (context) => new FileCacheStore(join(context.basePath, context.config.files), context.clock))
