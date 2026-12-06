---
"mimarjs": patch
---

Several WebSocket server processes now serve as one through Redis (`REVERB_SCALING_ENABLED`, `REVERB_SCALING_CHANNEL`): events, client events, presence members, cached events, the HTTP API's answers and `terminate_connections` cover every process, and the members of a process that stops or dies leave with it. `mimar reverb:install` sets an application up for the server: its credentials in `.env`, Echo, pusher-js and `ws` in `package.json`, Echo configured in `resources/js/app.tsx`, and `routes/channels.ts` mounted in `bootstrap/app.ts`. `mimar dev` runs the server when `BROADCAST_CONNECTION=reverb` (`--no-reverb` leaves it out). The server reports its activity on the `mimar:reverb.activity` diagnostics channel.
