---
"mimarjs": patch
---

The `mimar()` Vite plugin runs `mimar types` before every `vite build`, so a fresh clone of an application, where `.mimar/routes.ts` does not exist yet, builds. A failure stops the build with the command's error. `types: false` turns it off.
