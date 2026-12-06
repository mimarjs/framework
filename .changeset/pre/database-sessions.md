---
"mimarjs": patch
---

The `database` session driver. `SESSION_DRIVER=database` keeps each session in a row of the `sessions` table (SESSION_TABLE) on the default connection (or SESSION_CONNECTION), made by `await session.createTable()` in a migration: the session id as its key, the payload as JSON, the client's address and browser, `last_activity`, and a `user_id` column for authentication to fill. A session expires SESSION_LIFETIME after its last request, counted from `last_activity`, so shortening the lifetime applies to sessions already stored. Saving a session locks its row (`select … for update`) for the read-merge-write, so concurrent requests from several processes keep each other's writes. Expired rows are pruned now and then after a save. A SESSION_CONNECTION that names no connection stops the application at boot. The session conformance suite takes a `scope` option, for drivers whose store needs a unit of work.
