---
"mimarjs": patch
---

Configuration files, and two commands to go with them:

- **`mimar config:show <section>`** prints a section's values as `config()` reads them, each beside the variable it comes from. The section is a framework section, or one a file in `config/` exports; when both share a name, as `services` does, it prints both. Secrets are hidden: values named like keys, secrets, passwords and tokens, header values, and in a URL the password (or a user name standing alone) and secret query values. `--json` writes one entry per source, with the values and their variables. An unknown section is an error that lists the sections.
- **`mimar config:publish <section>`** writes `config/<section>.ts`, a change to a framework section. Its comment lists the section's settings, their variables and their defaults, and its function holds one example, commented out, so the file changes nothing until it is edited and the defaults stay the framework's. It never replaces a file unless given `--force`; `--all` writes every section and keeps the files that exist. `config/services.ts` also holds the application's own `services` section.
- A new application ships Laravel's ten files under Mimar's names: `app`, `auth`, `cache`, `database`, `storage`, `log`, `mail`, `queue`, `services` and `session`.

Upgrading: nothing to change. An existing application can add the files with `npx mimar config:publish --all`, which keeps its own `config/services.ts`. Their functions take parameters that only their comments use, which Biome's recommended rules warn about; the starter's `biome.json` turns `correctness/noUnusedFunctionParameters` off for `config/**`.
