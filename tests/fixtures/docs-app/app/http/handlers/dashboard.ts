import { auth } from 'mimarjs/auth'
import { type HttpRequest, view } from 'mimarjs/http'
import { html } from 'mimarjs/view'

export function show(_request: HttpRequest) {
    return view(() => html`<h1>Hello, ${auth.userOrFail().name}</h1>`)
}
