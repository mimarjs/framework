---
"mimarjs": patch
---

The `file` session driver no longer fails on Windows when two requests of one session save at the same time: a lock file being deleted by the other request is waited for instead of failing with EPERM.
