---
"mimarjs": patch
---

Typed pages and links. `mimarjs/client` is browser code, and imports the rest of the framework for types only. `PageProps<typeof handler>` is the type of the props a page gets from the handler, as the browser receives them. It covers each prop kind, and deferred and optional props are optional keys. The shared props come from the middleware named in `Register['inertia']`, and `errors` is always there. A handler that also redirects still types, and `PageProps<typeof a | typeof b>` is the union. `Wire<T>` is the type of a server value after the wire rules; one table tests it against `toWire` at compile time and at run time. `SharedProps` types a layout. `InputOf<typeof input>` types a form for a validation input: dates as strings, uploads as `File`, the password as a string.

`mimar types` writes `.mimar/routes.ts`, which browser code imports as `app/generated/routes`. It holds one `clientRoute()` per route whose handler is a named export of a file in the handlers folder. Each is keyed by the file and the export name, and typed from the handler through `import type`, so the bundle holds no server code. A route called with its parameters gives `{ url, method }`, for `<Link>` and `<Form>`. It also has `.url(params, query)`, `.method` and `.path`, and builds the same URLs as `route()`. The file is sorted and written only when it changes. `mimar types --check` writes nothing and exits with 1 when the file is missing or out of date. `--verbose` lists the routes left out. The `mimar()` Vite plugin runs the command when the development server starts, and again when a handler, a route file or `bootstrap/` changes (the `types` option; `false` turns it off).

Type changes elsewhere, for the above:

- `HttpResponse` takes a type parameter, so a handler's return type keeps the page it renders. `InertiaResponse` is an `HttpResponse` of its component and props. The helpers that send no page (`json()`, `redirect()` and the others) return `HttpResponse<null>`. A bare `HttpResponse` still accepts any response.
- `toJSON()` of the three paginators is typed as the fields it returns.
- The prop kinds carry whether they can be missing from a response.
- `HidesColumns` from `mimarjs/model` marks a model row and names its hidden columns.

`toWire` sends a `Float32Array`, as a vector column holds, as an array of numbers.
