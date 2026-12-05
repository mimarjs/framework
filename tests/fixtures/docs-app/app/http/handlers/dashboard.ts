import { auth } from 'mimar/auth'
import { type HttpRequest, view } from 'mimar/http'
import { html } from 'mimar/view'

export function show(_request: HttpRequest) {
    return view(() => html`<h1>Hello, ${auth.userOrFail().name}</h1>`)
}
