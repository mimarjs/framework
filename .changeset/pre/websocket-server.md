---
"mimarjs": patch
---

`npx mimar reverb:start` runs a WebSocket server that speaks the Pusher protocol, so Laravel Echo and pusher-js connect to it and the `reverb` broadcast connection publishes to it. This version serves public channels: the handshake, allowed origins, pings and idle connections, connection, message-size and rate limits, and the signed HTTP API (events, batch events, channels, connections) with `/up`. Settings come from Laravel Reverb's `REVERB_*` variables, or `config/reverb.ts` for several applications. It runs on the `ws` package, an optional peer: `npm install ws`.
