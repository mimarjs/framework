# Mimar

**A batteries-included web framework for Node.js, written in TypeScript, inspired by Laravel.**

Mimar gives a TypeScript developer what Laravel gives a PHP developer: one obvious way to build a complete application, from the first route to queues, mail, real-time and durable workflows, with one install and one version number. _Mimar_ is Turkish for "architect".

> **Status: alpha.** Every release is 0.0.x, and any release may change an API. The [upgrade guide](https://github.com/mimarjs/docs/blob/main/upgrade.md) says what changed in each.

Inspired by Laravel. Not affiliated with Laravel.

## Repositories

Like Laravel, Mimar keeps the framework, the base application, the starter kits, the guides and the installer apart:

- **[mimarjs/framework](https://github.com/mimarjs/framework)**, this one: the `mimarjs` package, its benchmarks and the repository tools.
- **[mimarjs/mimar](https://github.com/mimarjs/mimar)**: the base application a new project starts from (`npx create-mimar@latest`): Inertia and React with the Welcome and Error pages, with its own history and tests.
- **[mimarjs/react-starter-kit](https://github.com/mimarjs/react-starter-kit)**: the base application plus sign-in, registration, email verification, password reset, a dashboard and settings (`npx create-mimar@latest my-app --starter react`).
- **[mimarjs/vue-starter-kit](https://github.com/mimarjs/vue-starter-kit)** and **[mimarjs/svelte-starter-kit](https://github.com/mimarjs/svelte-starter-kit)**: the same kit, server and all, with Vue or Svelte pages (`--starter vue`, `--starter svelte`).
- **[mimarjs/docs](https://github.com/mimarjs/docs)**: the guides. Each release of `mimarjs` carries a copy of the guides for its version.
- **[mimarjs/installer](https://github.com/mimarjs/installer)**: the installer, published as `create-mimar`: `npx create-mimar@latest my-app`.
- **[mimarjs/examples](https://github.com/mimarjs/examples)**: small applications built on the framework, tested against its `main` branch.

To work on the framework and its guides, clone `mimarjs/framework` and `mimarjs/docs` side by side.

## Requirements

- Node.js 26 or newer (`.nvmrc` pins the major version)
- pnpm 11 (the version is pinned in `package.json`)

The framework runs TypeScript directly on Node's type stripping. Applications need no build step for the server.

## Working on the framework

```bash
pnpm install
pnpm check      # formatting and lint, type checks, layering, exports, API snapshot, documentation samples
pnpm test       # every test of the framework and the tools
```

| Path          | What it is                                                                                               |
| ------------- | -------------------------------------------------------------------------------------------------------- |
| `src/`        | The framework, published as `mimarjs`. One directory per module, with its tests beside the code          |
| `tests/`      | Tests across modules (the full stack, generators, uploads, sessions) and their fixture applications      |
| `bin/`        | The `mimar` command                                                                                      |
| `api/`        | The public API snapshot                                                                                  |
| `benchmarks/` | The performance harness and recorded results                                                             |
| `tools/`      | Repository checks (layering, exports, API snapshot, documentation samples) and the platform verification |

[CONTRIBUTING.md](CONTRIBUTING.md) explains how to make a change. [AGENTS.md](AGENTS.md) is the same material written for coding agents.

## License

MIT. See [LICENSE](LICENSE).
