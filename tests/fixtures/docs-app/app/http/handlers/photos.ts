import { type HttpRequest, json, noContent } from 'mimarjs/http'

export function index(_request: HttpRequest) {
    return json({ data: [] })
}

export function create(_request: HttpRequest) {
    return json({})
}

export function store(_request: HttpRequest) {
    return json({}, 201)
}

export function show(request: HttpRequest<{ photo: string }>) {
    return json({ id: request.params.photo })
}

export function edit(request: HttpRequest<{ photo: string }>) {
    return json({ id: request.params.photo })
}

export function update(request: HttpRequest<{ photo: string }>) {
    return json({ id: request.params.photo })
}

export function destroy(_request: HttpRequest<{ photo: string }>) {
    return noContent()
}
