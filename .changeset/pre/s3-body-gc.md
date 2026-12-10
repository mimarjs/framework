---
"mimarjs": patch
---

A file read from an S3 disk (`readStream()`, `get()`, a download or a range) is no longer empty or cut short when a garbage collection runs before its body is read: fetch cancels the unread body of a response that is collected, so the disk now keeps the response until its body is read.
