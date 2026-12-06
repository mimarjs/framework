---
"mimarjs": patch
---

`mimar dev`, the starter's `npm run dev`, runs what development needs in one terminal, and puts each process's name in front of every line it writes:

- the server (`mimar serve`), restarted when one of its files changes: code, JSON or `.env` under the server's folders, with changes saved together restarting it once;
- Vite's development server, when the application has a vite.config, through the application's own Vite;
- `mimar types`, at the start and after a change to a handler, a route file or `bootstrap/`, with a line only when it rewrote the file or failed.

A process that stops on its own is reported and started again, waiting longer each time it fails again as it starts, and the others keep running. Ctrl+C stops them all, giving each 5 seconds. `mimar dev` stops each process by closing an IPC channel to it, which works the same on Windows, so when `mimar dev` is killed its processes stop too. Flags: `--port`, `--host` and `--no-vite`.

The processes get `MIMAR_DEV=1`. A command run with it and an IPC channel stops gracefully when the channel closes. Under it, the `mimar()` Vite plugin leaves `mimar types` to `mimar dev`.

`isServerFile(path, patterns?)` from `mimarjs/vite` says whether a file is one of the server's. The `mimar()` plugin uses it too, so a write to the SQLite database under `database/` no longer reloads the page. `Io` has a `colors` getter.
