---
"mimarjs": patch
---

`PageProps<typeof handler>` keeps the shared props and `errors` when the handler renders its page without props of its own (`inertia.render('Auth/Login')`).
