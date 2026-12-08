---
"mimarjs": patch
---

What a published package needs from a service provider:

- **Frontend files.** `app.routing().assets(directory)` in a provider serves a package's built files at `/vendor/<provider name>/`; the directory may be a `file:` URL (`new URL('../dist', import.meta.url)`). `vendorAsset('billing', 'portal.css')` from `mimarjs/routing` links to one with a hash of its content, under `ASSET_URL` when it is set; a request with the current hash is cached for a year, any other for an hour. A file in the application's `public/vendor/<name>/` is served and linked in place of the package's. Dotfiles and paths that leave the folder are not served. A missing folder (`E_ASSETS_NOT_FOUND`), and `assets()` outside a provider or under a name that cannot be part of a URL (`E_INVALID_ASSETS`), stop startup.
- **Install commands.** `defineInstallCommand({ name, description, files, next })` from `mimarjs` makes the command that copies a package's page sources into the application (`npx mimar billing:install`). It writes nothing when one of the files is already there, unless given `--force`.
- **Drivers.** `app.db().extend(name, factory)` registers a database driver for a connection's `driver`. `testBroadcastDriver(name, setup)` in `mimarjs/testing/conformance` checks a broadcast driver the way the built-in `pusher` and `log` drivers are checked.
- **Definitions.** `app.add()` takes every kind of definition, schedules included, and `mimar about` and the duplicate-name message say which provider added one (`app.add() in the "billing" provider`). Features, mailables and notifications added by a provider are listed among the discovered definitions.
- **Precedence.** A second `exceptions.render()` for one error class replaces the first, so the application's provider, listed last, replaces a package's renderer. A scheduled command is found by name, so the schedule runs the application's command when it replaces a package's.

Upgrading: nothing to change. If two of your providers render the same error class, the later one now wins where the earlier one did. Tests that compare the source `mimar about` shows for a definition added in a provider see the provider's name.
