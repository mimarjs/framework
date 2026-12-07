---
"mimarjs": patch
---

`mimar types` runs when the environment is incomplete, with its problems as warnings, as `optimize` does. A production build runs it through the Vite plugin, and the build stage of a container image has no `APP_KEY`, so `npm run build` failed there.
