---
"mimarjs": patch
---

Server-side rendering for Inertia. With `INERTIA_SSR=true` a first visit's page arrives rendered, and the client hydrates it. The server bundle, built with `vite build --ssr`, runs in a pool of worker threads inside the application (`INERTIA_SSR_WORKERS`), so there is no separate render server to start. `INERTIA_SSR_BUNDLE` names the bundle when it is not the first of `bootstrap/ssr/ssr.js`, `ssr.mjs`, `app.js` and `app.mjs`. While Vite's development server runs, it renders the pages instead.

A render never fails the request. When it throws, takes longer than `INERTIA_SSR_TIMEOUT` (2 seconds), or loses its worker, the error is reported and the page goes out for the browser to render. A worker that runs too long is stopped, and a worker that stops is replaced. A missing or broken bundle is reported once. The middleware's `ssr` option turns rendering off, for every page or per request. Each render is traced on the `mimar:view.render` channel.

The `mimar()` Vite plugin:

- serves `POST /__inertia_ssr` on the development server from `resources/js/ssr.tsx` (the `ssr` option), unless Inertia's own Vite plugin is in the config;
- makes `createServer()` from `@inertiajs/*/server` return the render function rather than start a server;
- now runs before the other plugins, and in builds as well as on the development server.

`head.with(markup)` writes the head tags followed by `markup`. A title, a meta tag of the same name or property, or a canonical link in `markup` takes the place of the one `head()` would write. A root view's `head` is now these tags: those of `head()`, merged with a server-rendered page's own. The default root view no longer calls `head()` itself, so a custom root view should write `${head}`.
