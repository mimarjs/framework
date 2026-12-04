import { type Html, head, html } from 'mimar/view'

/** The page around every view: the head tags set by the route and the handler, and the body. */
export function layout(body: Html): Html {
    return html`<!doctype html>
<html lang="en">
    <head>
        <meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1">
        ${head()}
        <style>
            body { font: 16px/1.5 system-ui, sans-serif; margin: 0; color: #1d1d1f; background: #fafaf7; }
            main { max-width: 36rem; margin: 3rem auto; padding: 0 1rem; }
            label { display: block; font-weight: 600; margin-top: 1rem; }
            input, textarea { width: 100%; box-sizing: border-box; font: inherit; padding: 0.5rem; }
            [aria-invalid="true"] { border-color: #b3261e; }
            .error { color: #b3261e; margin: 0.25rem 0 0; }
            .status { background: #e6f4ea; padding: 0.75rem 1rem; border-radius: 0.5rem; }
            button { margin-top: 1rem; font: inherit; padding: 0.5rem 1.25rem; }
            ol { list-style: none; padding: 0; }
            li { border-top: 1px solid #ddd; padding: 1rem 0; }
            li img { float: right; border-radius: 0.5rem; object-fit: cover; }
        </style>
    </head>
    <body>
        <main>${body}</main>
    </body>
</html>`
}
