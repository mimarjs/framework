import { auth, verification } from 'mimarjs/auth'
import { back, type HttpRequest, view } from 'mimarjs/http'
import { html } from 'mimarjs/view'
import * as dashboard from 'app/http/handlers/dashboard'

export function notice(_request: HttpRequest) {
    return view(() => html`<p>Open the link we mailed to ${auth.userOrFail().email}.</p>`)
}

export async function send(_request: HttpRequest) {
    const sent = await verification.send(auth.userOrFail(), verify)
    return back().with('status', sent ? 'A new link is on its way.' : 'A link went out less than a minute ago.')
}

export async function verify(request: HttpRequest<{ id: string; hash: string }>) {
    await verification.verify(request)
    return auth.redirectIntended(dashboard.show)
}
