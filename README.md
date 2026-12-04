# Mimar

**A batteries-included web framework for Node.js, written in TypeScript, inspired by Laravel.**

Mimar gives a TypeScript developer what Laravel gives a PHP developer: one obvious way to build a complete application, from the first route to queues, mail, real-time and durable workflows, with one install and one version number. _Mimar_ is Turkish for "architect".

> **Status: pre-alpha.** The framework is being built. Nothing is published yet, and every API may change.

Inspired by Laravel. Not affiliated with Laravel.

## Repositories

Like Laravel, Mimar has three repositories:

- **[mimarjs/framework](https://github.com/mimarjs/framework)**, this one: the `mimar` package, the `create-mimar` installer, example applications, benchmarks and repository tools.
- **[mimarjs/mimar](https://github.com/mimarjs/mimar)**: the application skeleton a new project starts from (`npm create mimar@latest`), with its own history and tests.
- **[mimarjs/docs](https://github.com/mimarjs/docs)**: the guides. Each release of `mimar` carries a copy of the guides for its version.

To work on all three, clone them side by side: `mimarjs/framework`, `mimarjs/mimar` and `mimarjs/docs`.

## Requirements

- Node.js 26 or newer (`.nvmrc` pins the major version)
- pnpm 11 (the version is pinned in `package.json`)

The framework runs TypeScript directly on Node's type stripping. Applications need no build step for the server.

## Working on the framework

```bash
pnpm install
pnpm check      # formatting and lint, type checks, layering, exports, API snapshot, documentation samples
pnpm test       # every test in the workspace
```

| Path                    | What it is                                                                                               |
| ----------------------- | -------------------------------------------------------------------------------------------------------- |
| `packages/mimar`        | The framework, published as `mimar`. One directory per module under `src/`                               |
| `packages/create-mimar` | The installer behind `npm create mimar@latest`                                                           |
| `examples/`             | Applications used by the end-to-end tests and the benchmarks                                             |
| `benchmarks/`           | The performance harness and recorded results                                                             |
| `tools/`                | Repository checks (layering, exports, API snapshot, documentation samples) and the platform verification |

[CONTRIBUTING.md](CONTRIBUTING.md) explains how to make a change. [AGENTS.md](AGENTS.md) is the same material written for coding agents.

## License

MIT. See [LICENSE](LICENSE).
