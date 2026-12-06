---
"mimarjs": patch
---

The database cache store retries a lock statement that MySQL chose as a deadlock victim when several processes race for one lock, instead of failing the caller.
