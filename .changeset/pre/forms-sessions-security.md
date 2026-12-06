---
"mimarjs": patch
---

Server-rendered forms, end to end: validation with typed inputs (`input()`, `v.*`, `request.validate()`, Precognition), uploads checked by their bytes, sessions with `cookie`, `file` and `memory` drivers, flash data, encrypted cookies, CSRF protection, rate limiting (`throttle()`, `rateLimit`), the `html` view helper with escaping by context, head metadata, translations, custom error pages and a debug page that never shows in production, maintenance mode (`mimar down`, `mimar up`), method spoofing, and the generators `make:handler`, `make:middleware`, `make:command`, `make:provider` and `make:test`. A resource's default parameter is now in snake case: `route.resource('/blog-posts', …)` uses `{blog_post}`.
