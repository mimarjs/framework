---
"mimarjs": patch
---

Live props and broadcast notifications. `inertia.live(value).on(event, payload)` makes a prop that the page reloads when the event is broadcast: the channels and the name come from the event's `broadcast` options, `.on(name, channels)` hears a message without an event, and `.throttle()` spaces the reloads; the page object lists them in `liveProps`, as the Inertia protocol does. Notifications gain a `broadcast` channel: the data goes out on the recipient's private channel (`users.1`, or what `receivesBroadcastNotificationsOn()` returns) as Laravel's `BroadcastNotificationCreated`, so Echo's `notification()` hears it; `notify.route({ broadcast })` sends to channels. `reverb:install` also adds `live: echo()` to `createInertiaApp()`.
