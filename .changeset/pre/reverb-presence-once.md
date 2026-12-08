---
"mimarjs": patch
---

The WebSocket server, scaled through Redis, no longer tells a presence subscriber twice that a member joined. When another process announced a member that the subscriber's member list already named, the announcement could arrive after the list and was sent on; a leave from before the list was made could arrive the same way. A subscriber now hears only of the joins and leaves that change the members it knows of.
