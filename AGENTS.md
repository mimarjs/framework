# Instructions for coding agents

This is the **framework** repository of Mimar (`mimarjs/framework`), a Laravel-inspired web framework for Node.js written in TypeScript. The base application (`mimarjs/mimar`), the starter kits (`mimarjs/react-starter-kit`, `mimarjs/vue-starter-kit`, `mimarjs/svelte-starter-kit`) and the guides (`mimarjs/docs`) are separate repositories, checked out next to this one.

## Before you start

1. If `PLAN.md` exists in the folder that holds this checkout (`../PLAN.md`), you are in the maintainer's checkout: read `PLAN.md`, then `STATUS.md`, then `plan/06-agent-playbook.md`, and follow the playbook. Those files and `reference/` are deliberately not under version control: never commit them, and never mention their paths, section numbers or work package numbers in code, comments, guides or commit messages.
2. Run `pnpm install && pnpm check && pnpm test`. If the tree is not green, fix that first or stop and report it.

## Rules

[CONTRIBUTING.md](CONTRIBUTING.md) is the complete list. The ones most often broken:

- Node 26 runs the `.ts` files directly, so only erasable syntax: no `enum`, no parameter properties, no decorators, no value `namespace`. Use `import type` for types and write relative imports with their `.ts` extension.
- A module's `index.ts` contains only re-exports. Other modules import it through that file only, and only from a lower layer (see `tools/layers.json`). `node tools/check-layers.ts` tells you when you break this.
- No module-level mutable state (`let`, `var`, a module-level `Map` or `Set`).
- `Temporal`, never `Date`.
- Every error extends `MimarError`, has a `code`, and has a test asserting its message.
- Tests use `node:test` and `node:assert/strict` only, in `tests/<module>/` (cross-module ones in `tests/integration/`), never in `src/`. Type tests go in `*.test-d.ts`.
- Do not add a dependency.
- Do not guess Mimar's API from Laravel PHP, AdonisJS, NestJS or Express. When the existing code and guides do not answer a question, ask.

## Verifying your work

`pnpm check` and `pnpm test` must both pass. A change in behaviour also updates its guide in the docs checkout; `pnpm check` type-checks the guides' samples when it finds that checkout. If you changed the public API on purpose, run `pnpm api:update` and include `api/` in the same commit. A change users will notice needs a changeset (`pnpm changeset`).

Commit subjects follow `<module>: <what changed>`.
