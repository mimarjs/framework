import type { HttpRequest } from 'mimarjs/http'
import { inertia } from 'mimarjs/inertia'

export async function create(_request: HttpRequest) {
    return inertia.render('Auth/ForgotPassword', { status: null as string | null })
}
