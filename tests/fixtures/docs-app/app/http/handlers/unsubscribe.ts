import { type HttpRequest, text } from 'mimarjs/http'

export function show(request: HttpRequest<{ user: string }>) {
    return text(`Unsubscribed user ${request.params.user}.`)
}
