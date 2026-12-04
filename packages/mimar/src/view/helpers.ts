// Helpers for server-rendered forms.
import { MimarError } from '../errors/index.ts'
import { session } from '../session/index.ts'
import { type Html, html } from './html.ts'

/** The hidden `_token` field every form posted without JavaScript needs. */
export function csrfField(): Html {
    return html`<input type="hidden" name="_token" value="${session.token()}">`
}

/**
 * The hidden `_method` field that makes a form's POST a PUT, PATCH or DELETE. For a multipart form, put
 * `?_method=PUT` in the form's action instead: the body is read after routing.
 */
export function methodField(method: 'PUT' | 'PATCH' | 'DELETE'): Html {
    if (!['PUT', 'PATCH', 'DELETE'].includes(method)) {
        throw new MimarError('E_INVALID_METHOD', `methodField() takes PUT, PATCH or DELETE, not ${String(method)}.`)
    }
    return html`<input type="hidden" name="_method" value="${method}">`
}

/** What an error page view receives (resources/views/errors/404.ts and friends). */
export interface ErrorPage {
    readonly status: number
    /** The status text: Not Found, Page Expired, Server Error… */
    readonly title: string
    /** The error's message; "Server Error" for a 5xx outside debug mode. */
    readonly message: string
}
