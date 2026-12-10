---
"mimarjs": patch
---

Configuration files, and two commands to go with them:

- **`mimar config:show <section>`** prints a section's values as `config()` reads them, each beside the variable it comes from. The section is a framework section, or one a file in `config/` exports; when both share a name, as `services` does, it prints both. Secrets are hidden: values named like keys, secrets, passwords and tokens, header values, and in a URL the password (or a user name standing alone) and secret query values. `--json` writes one entry per source, with the values and their variables. An unknown section is an error that lists the sections.
- **`mimar config:publish <section>`** writes `config/<section>.ts`, as Laravel's config files are written: it sets each of the section's settings from its variable and default, such as `session.driver = env.string('SESSION_DRIVER', 'database')`, so a default is changed where it is read. As written, a file builds the values the framework builds. A setting a file leaves out, such as the tracing endpoint, which is built from two of OpenTelemetry's variables, keeps the framework's value, and the file's comment names its variables. The files are in the package's `stubs/config` folder. `config:publish` never replaces a file unless given `--force`; `--all` writes every section and keeps the files that exist. `config/services.ts` also holds the application's own `services` section.
- A new application ships Laravel's ten files under Mimar's names: `app`, `auth`, `cache`, `database`, `storage`, `log`, `mail`, `queue`, `services` and `session`.

Upgrading: nothing to change. An existing application can add the files with `npx mimar config:publish --all`, which keeps its own `config/services.ts`. Once a file is published, its defaults are the application's: when a later Mimar changes a default, the upgrade guide says so, and the published file keeps the old one until it is edited.
