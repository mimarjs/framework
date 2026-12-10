---
"mimarjs": patch
---

A response body read some time after the response arrived, such as `text()` on each of `http.pool()`'s results, is no longer empty when a garbage collection ran in between: fetch cancels the unread body of a response that is collected, so the client now keeps the response until its body is read.
