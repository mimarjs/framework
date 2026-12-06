---
"mimarjs": patch
---

The Kysely escape hatch. `mimarjs/db/kysely` exports `kysely<Database>(connection?)`, a Kysely instance whose queries Kysely compiles and the framework runs: on the current connection, in the current transaction, through the query channel (so `expectQueryCount` and the query log count them) and with the framework's value codecs (timestamps are `Temporal.Instant`). `stream()` reads through a cursor. Kysely's own `transaction()` throws an error that points at `db.transaction()`. Kysely is an optional peer dependency, needed only by applications that import the subpath.
