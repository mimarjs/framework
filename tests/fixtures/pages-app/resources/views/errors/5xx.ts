import { type ErrorPage, html } from 'mimar/view'

export default (error: ErrorPage) => html`<h1>Our fault (${error.status})</h1><p>${error.message}</p>`
