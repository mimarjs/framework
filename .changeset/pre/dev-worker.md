---
"mimarjs": patch
---

`mimar dev` runs a queue worker beside the server when `QUEUE_CONNECTION` is not `sync`. It starts again with the server when a server file changes, so it runs the jobs' code as it is now. `--no-queue` leaves it out.
