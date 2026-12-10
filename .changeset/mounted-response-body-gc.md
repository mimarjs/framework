---
"mimarjs": patch
---

The body of a fetch `Response` that a mounted handler answers with is no longer empty through `app.fetch()` when a garbage collection runs before it is read: the kernel's response now keeps the handler's until its body is read.
