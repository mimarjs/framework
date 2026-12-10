import { type HttpRequest, text } from 'mimarjs/http'

export function show(request: HttpRequest<{ file: string }>) {
    return text(`Download ${request.params.file}.`)
}
