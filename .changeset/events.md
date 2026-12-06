---
"mimarjs": patch
---

Add events and listeners. `defineEvent<Payload>('orders.placed')` in `app/events/` and `listen(Event, handler)` in `app/listeners/` are found at startup. Listeners run in a fixed order, and the first to throw stops the rest and reaches the dispatcher. Inside a database transaction they wait for it to commit, unless one asks for `atDispatch`. `{ queue: true }` runs a listener on a worker as the job `listener:<event>:<file>#<export>`. Models dispatch `Post.created`, `Post.updated` and `Post.deleted` after their writes. Also new: `dispatchLater()`, `events.fake()` with its assertions, and the `make:event`, `make:listener` and `make:job` generators.
