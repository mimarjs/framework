import { type HttpRequest, redirect } from 'mimar/http'
import { inertia } from 'mimar/inertia'

export async function create(_request: HttpRequest) {
    return inertia.render('Auth/Register', {})
}

export async function store(_request: HttpRequest) {
    return redirect('/')
}
