---
"mimarjs": patch
---

`mimar reverb:install` sets up broadcasting in an application made from the Vue or Svelte starter kit as it does in one made from the React kit: it adds `@laravel/echo-vue` or `@laravel/echo-svelte` where it adds `@laravel/echo-react` for React, configures Echo in `resources/js/app.ts`, and hands live props to Echo through `@inertiajs/vue3/echo` or `@inertiajs/svelte/echo`. It finds the page library from the application's `package.json`.

Upgrading: nothing to change.
