import { defineConfig } from 'mimarjs'

// The Redis connections: `default`, and `cache` for the cache on a database of its own.
//
// Each setting is read from the environment variable it names, with its default after it. Change a default here, or
// set a value in code, such as one no variable can hold; a setting this file leaves out keeps the framework's value.
// `npx mimar config:show redis` prints the values in use, and `npx mimar docs redis` is the guide.
export default defineConfig('redis', (redis, env) => {
    // The default connection uses REDIS_DB, or the database REDIS_URL's path names: redis://127.0.0.1:6379/2.
    const url = env.string('REDIS_URL') || null
    const urlDatabase = /^\/(\d+)$/.exec(URL.parse(url ?? '')?.pathname ?? '')?.[1]

    redis.connections.default = {
        url,
        host: env.string('REDIS_HOST', '127.0.0.1'),
        port: env.number('REDIS_PORT', 6379),
        username: env.string('REDIS_USERNAME') || null,
        password: env.string('REDIS_PASSWORD') || null,
        database: env.number('REDIS_DB', Number(urlDatabase ?? 0)),
        timeout: env.duration('REDIS_TIMEOUT', '5s'),
    }
    // The cache's connection, on a database of its own.
    redis.connections.cache = {
        url,
        host: env.string('REDIS_HOST', '127.0.0.1'),
        port: env.number('REDIS_PORT', 6379),
        username: env.string('REDIS_USERNAME') || null,
        password: env.string('REDIS_PASSWORD') || null,
        database: env.number('REDIS_CACHE_DB', 1),
        timeout: env.duration('REDIS_TIMEOUT', '5s'),
    }

    // A connection of its own for counters, on database 2, used with redis.connection('counters'):
    // redis.connections.counters = { ...redis.connections.default!, database: 2 }
})
