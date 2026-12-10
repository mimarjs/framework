import { defineConfig } from 'mimarjs'
import { slug } from 'mimarjs/str'

// The cache store, the prefix of its keys, and where each store keeps its entries.
//
// Each setting is read from the environment variable it names, with its default after it. Change a default here, or
// set a value in code, such as one no variable can hold; a setting this file leaves out keeps the framework's value.
// `npx mimar config:show cache` prints the values in use, and `npx mimar docs cache` is the guide.
export default defineConfig('cache', (cache, env) => {
    cache.store = env.string('CACHE_STORE', 'memory')
    cache.prefix = env.string('CACHE_PREFIX', `${slug(env.string('APP_NAME', 'Mimar')) || 'mimar'}-cache-`)

    // The memory store keeps at most this many entries.
    cache.memoryLimit = env.number('CACHE_MEMORY_LIMIT', 10_000)
    cache.files = 'storage/framework/cache'

    // The database store's connection (null is the default one) and table.
    cache.connection = env.string('CACHE_CONNECTION') ?? null
    cache.table = env.string('CACHE_TABLE', 'cache')

    // The Redis store's connection: `cache`, on a database of its own.
    cache.redisConnection = 'cache'
})
