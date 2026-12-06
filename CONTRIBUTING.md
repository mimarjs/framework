# Contributing to Mimar

Thank you for helping. This file says how the repository is organised and what a change needs before it is merged. [AGENTS.md](AGENTS.md) holds the same rules for coding agents.

## Setup

You need Node.js 26 or newer and pnpm 11.

```bash
pnpm install
pnpm check
pnpm test
```

Both must pass before you start. Never build on a failing tree.

## Commands

| Command                                                          | Does                                                                                                          |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `pnpm check`                                                     | Biome, `tsc --noEmit`, type tests, layering, exports, the API snapshot, documentation samples                 |
| `pnpm test`                                                      | Every test of the framework and the tools (SQLite only, unless services are available)                        |
| `pnpm test:db`                                                   | The database tests against PostgreSQL and MySQL (start them with `docker compose up -d` in `tools/services/`) |
| `node --test --conditions=mimar-source tests/<module>/*.test.ts` | One module's tests                                                                                            |
| `pnpm build`                                                     | Emit `dist/` with declarations                                                                                |
| `pnpm api:update`                                                | Refresh the API snapshot after an intended change to the public API                                           |
| `pnpm format`                                                    | Apply Biome's formatting and safe fixes                                                                       |
| `pnpm changeset`                                                 | Record a change that users will notice                                                                        |

To run the database tests against servers you already have instead of the containers, point them at an empty database on each: `TEST_POSTGRES_URL=postgres://user:secret@127.0.0.1:5432/mimar_test TEST_MYSQL_URL=mysql://user:secret@127.0.0.1:3306/mimar_test pnpm test:db`. The tests create and drop their own tables (`conformance_*`).

## How the framework is organised

`src/` has one directory per module. A module's `index.ts` contains only re-exports and is its whole surface: other modules import it through that file and nothing else.

Modules are layered. A module imports only from lower layers; a same-layer import must be listed in `tools/layers.json` with the reason. `tools/check-layers.ts` enforces this, and the layers are:

| Layer             | Modules                                                                                                        |
| ----------------- | -------------------------------------------------------------------------------------------------------------- |
| 0 Support         | `support`, `str`, `errors`, `env` (Node built-ins only)                                                        |
| 1 Core            | `scope`, `time`, `container`, `config`, `log`, `crypt`, `hash`, `tracing`, `task`, `console`                   |
| 2 Infrastructure  | `db`, `schema`, `redis`, `cache`, `storage`, `http-client`                                                     |
| 3 Domain plumbing | `model`, `migrations`, `factory`, `pagination`, `queue`, `events`, `schedule`, `feature`                       |
| 4 HTTP            | `http`, `routing`, `cookie`, `session`, `validation`, `view`, `vite`, `inertia`, `auth`, `broadcast`, `client` |
| 5 Composed        | `mail`, `notification`, `workflow`, `reverb`                                                                   |
| 6 Foundation      | `foundation`, `testing`                                                                                        |

A module with a `subpath` in `tools/layers.json` is public (`mimarjs/http`, `mimarjs/db`, …). The `exports` map of `package.json` must list exactly those, which `tools/check-exports.ts` checks.

## Rules for code

- **TypeScript that Node can strip.** No `enum`, no `namespace` with values, no parameter properties, no decorators. `import type` for types. Relative imports carry their extension: `import { x } from './x.ts'`.
- **No module-level mutable state.** No `let` or `var` at module level, no module-level `Map` or `Set`. State lives on the application instance or in the scope. The only exception is the scope's own `AsyncLocalStorage`.
- **Dates and times are `Temporal` values**, never `Date`. Read the current time only through `now()`.
- **Errors** extend `MimarError` and carry a stable `code`. A message says what is wrong, where, and what to do, in one to three sentences, and every message has a test that asserts its text.
- **Public names** come from Laravel when Laravel has a name for the thing, in camelCase. An API that refers to something the application defined takes the thing itself, never its name as a string.
- **Formatting** is Biome's: four spaces, single quotes, no semicolons, 140 columns. Framework classes keep private members in `#private` fields, so nothing outside the framework can depend on them. Model classes are the exception (a `Proxy` cannot reach `#` fields) and use `private`, as guides and starter code do.
- **Dependencies** are a closed list. Adding one needs the maintainers' agreement before the pull request.

## Tests

- Tests use `node:test` and `node:assert/strict`, and live in `tests/`, as Laravel's do: `tests/<module>/` holds a module's tests (`tests/db/pool.test.ts` for `src/db/pool.ts`), `tests/integration/` the tests that go through an application or several modules, and `tests/fixtures/` their applications. `src/` holds only what the package ships; the conformance suites in `src/testing/conformance` ship, for driver authors. Type tests are `*.test-d.ts` files, checked by `tsc`, using `Equal` and `assertTrue` from the `support` module and `// @ts-expect-error` for what must not compile.
- A bug fix starts with a failing test. Tests never sleep on real time, never depend on order, and never share data.

## Documentation

Guides live in the [docs repository](https://github.com/mimarjs/docs) and are copied into the package at release. A change that adds or alters behaviour updates its guide there, in a commit that goes with the framework change. Clone the docs next to this repository (or set `MIMAR_DOCS_PATH`) so `pnpm check` can test the samples. Every `ts` code block must type-check (`tools/check-docs.ts` checks them against a fixture application); a block that is deliberately partial has `<!-- snippet -->` on the line before it. Write plainly, for someone who has never used Laravel.

## The public API snapshot

`api/` holds the declarations of every public entry. `pnpm check` fails when the build differs from it. After an intended change, run `pnpm api:update` and commit the snapshot with the change, so reviewers see exactly how the public API moved.

## Commits and pull requests

- Short branches, squash merges, `main` always releasable.
- Commit subject: `<module>: <what changed>`, for example `db: add whereIn to the query builder`.
- A change users will notice adds a changeset (`pnpm changeset`) with one line written for them.
- The pull request description says what changed, why, and how it was tested, and lists any change to the public API.

By contributing you agree that your contribution is licensed under the MIT license of this repository.
