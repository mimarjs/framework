import { auth } from 'mimarjs/auth'
import { type HttpRequest, json } from 'mimarjs/http'

/** The signed-in user. */
export function show(_request: HttpRequest) {
    return json({ data: auth.userOrFail() })
}
