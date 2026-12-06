---
"mimarjs": patch
---

The WebSocket server (`mimar reverb:start`) now serves private and presence channels, checking the signature the application's `/broadcasting/auth` gives. Presence channels list their members, count each user once across tabs, and announce who joins and leaves. Cache channels replay their latest event to new subscribers. Client events (Echo's `whisper`) reach the other subscribers of private and presence channels, from members by default (`REVERB_APP_ACCEPT_CLIENT_EVENTS_FROM`). The HTTP API answers a presence channel's users and `user_count`, and closes a user's connections with `terminate_connections`.
