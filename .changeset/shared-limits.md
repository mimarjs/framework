---
"mimarjs": patch
---

Rate limits and password reset tokens are kept in the default cache store, so with `CACHE_STORE` set to `file`, `database` or `redis` they hold across every process that shares it; `memory` keeps them per process as before, and `null` keeps them in memory instead of turning them off. Of two resets with one token at the same moment, one succeeds. Add the `redis` session driver: `SESSION_DRIVER=redis` keeps sessions on the Redis connection `SESSION_CONNECTION` names (`default` by default). `CacheSessionStore` keeps sessions in any cache, and `CacheRateLimitStore` keeps rate limits in one.
