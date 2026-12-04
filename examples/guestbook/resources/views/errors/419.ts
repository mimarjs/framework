import { type ErrorPage, html } from 'mimar/view'
import { layout } from '../layout.ts'

/** A form sent without this site's CSRF token: by another site, or after the session ended. */
export default (_error: ErrorPage) =>
    layout(html`<h1>This page expired</h1>
        <p>Go back, reload the page and send the form again.</p>`)
