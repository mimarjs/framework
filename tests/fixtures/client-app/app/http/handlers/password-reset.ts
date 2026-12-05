import type { HttpRequest } from 'mimar/http'
import { inertia } from 'mimar/inertia'

export async function create(_request: HttpRequest) {
    return inertia.render('Auth/ForgotPassword', { status: null as string | null })
}
