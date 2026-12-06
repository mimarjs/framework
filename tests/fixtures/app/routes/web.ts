import type { Router } from 'mimarjs/routing'
import { json, type HttpRequest } from 'mimarjs/http'

export function show(request: HttpRequest<{ id: string }>) {
    return json({ id: request.paramInt('id') })
}

export default (route: Router) => {
    route.get('/items/{id}', show)
}
