---
"mimarjs": patch
---

Broadcasting: events can go out to browsers over WebSockets. `defineEvent` takes `broadcast: { on, with, as, queue }`; channels are made with `channel()`, `privateChannel()` and `presenceChannel()`; `routes/channels.ts` decides who may subscribe through `POST /broadcasting/auth`. Ships `reverb`, `pusher`, `log` and `null` connections, `broadcast.send()` for a message without an event, `{ toOthers: true }` on dispatch, and `broadcast.fake()` for tests.
