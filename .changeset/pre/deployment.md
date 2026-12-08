---
"mimarjs": patch
---

Deployment. `mimar optimize` writes `bootstrap/cache/manifest.ts`, the files discovery finds, and a boot with `APP_ENV=production` imports them from it instead of walking the folders; a file deleted since stops the boot with a message to run `optimize` again. `mimar optimize:clear` removes the manifest and clears the default cache store. Both take `--except`, and a provider adds its own commands to them with `app.optimizes({ optimize, clear })`. `mimar about` shows under Cache whether discovery is cached. `mimar serve --workers=<n|auto>` (or `SERVER_WORKERS`) serves from several processes sharing the port: a process that exits is replaced, one that cannot start stops the rest, and SIGTERM stops each gracefully. The application runs under Node's permission model with read access to its folder and write access to `storage/` and the uploads folder; the deployment guide lists the flags.
