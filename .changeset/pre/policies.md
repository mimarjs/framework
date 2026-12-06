---
"mimarjs": patch
---

Policies and mandatory authorization. `mimarjs/auth` exports `definePolicy` (one policy per model, with an optional `before`), `authorize(PostPolicy.update, post)` (throws `AuthorizationError`: 403 with the ability's message, or a plain 404 for `denyAsNotFound()`; a guest gets `AuthenticationError`), `can(...)` for UI flags, `allow`, `deny(message)`, `denyAsNotFound()` and `allowGuests(...)`. Abilities are passed by reference and their subjects are type-checked; an ability whose user may be `null` must be wrapped in `allowGuests`, and a plain ability never sees a guest. An input's authorizer may return a decision (`deny('…')`, `denyAsNotFound()`) as well as a boolean. Boot refuses an input exported from `app/http/handlers` or `app/http/inputs` without `.authorize(...)`, and `request.validate()` names the problem at run time. New generator: `make:policy Post`, and `make:model Post --policy`.
