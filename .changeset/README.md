# Changesets

Every change that affects users adds a changeset: run `pnpm changeset`, choose `patch`, and write one line for users. Every release during development is an alpha numbered `0.0.x` (`0.0.1-alpha.1`, then `0.0.2`, …): one patch version per release, and any release may break. Every break is listed in the upgrade guide of the docs repository with the fix.
