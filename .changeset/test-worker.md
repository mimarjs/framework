---
"mimarjs": patch
---

`app.work()` on the test application runs a queue worker in a test, without a watchdog thread: `await app.work({ stopWhenEmpty: true })`.
