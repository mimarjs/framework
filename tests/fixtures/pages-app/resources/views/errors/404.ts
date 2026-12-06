import { type ErrorPage, html } from 'mimarjs/view'

export default (error: ErrorPage) => html`<h1>Lost? (${error.status} ${error.title})</h1><p>${error.message}</p>`
