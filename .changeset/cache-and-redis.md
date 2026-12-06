---
"mimarjs": patch
---

Add the cache, `mimarjs/cache`: `cache.get`, `put`, `remember`, `flexible`, `increment` and the rest, on the `memory` (the default), `file`, `database`, `redis` and `null` stores, chosen with `CACHE_STORE`. Atomic locks with `cache.lock(name, ttl)`: `acquire`, `release`, `block`, `get`, `refresh` and `cache.restoreLock`. `cache.createTables()` makes the `database` store's tables in a migration; `cache:clear`, `cache:forget` and `cache:prune` manage a store; `app.cache().extend()` adds one, checked with `testCacheStore`. Values are plain data: a model is refused with a message saying what to cache instead. Add `mimarjs/redis`: `redis.connection()` is a node-redis client on the `REDIS_` settings, from the optional `redis` package.
