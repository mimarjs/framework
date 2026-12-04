import { type ErrorPage, html } from 'mimar/view'

export default (error: ErrorPage) => html`<h1>Lost? (${error.status} ${error.title})</h1><p>${error.message}</p>`
