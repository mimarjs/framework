---
"mimarjs": patch
---

Add `mimar install:api`: bearer tokens for the application's users. It writes the `ApiToken` model and its migration, the middleware that signs a request in by its token, `routes/api.ts` with the routes that issue, use and revoke a token, and their tests, and mounts `routes/api.ts` in `bootstrap/app.ts`.
