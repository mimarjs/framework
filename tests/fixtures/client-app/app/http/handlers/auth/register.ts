import { type HttpRequest, redirect } from 'mimarjs/http'
import { inertia } from 'mimarjs/inertia'

export async function create(_request: HttpRequest) {
    return inertia.render('Auth/Register', {})
}

export async function store(_request: HttpRequest) {
    return redirect('/')
}
