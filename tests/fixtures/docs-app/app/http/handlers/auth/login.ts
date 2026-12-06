import { auth } from 'mimarjs/auth'
import { type HttpRequest, rateLimit, redirect, view } from 'mimarjs/http'
import { anyone, input, v, ValidationError } from 'mimarjs/validation'
import { csrfField, html } from 'mimarjs/view'
import * as dashboard from 'app/http/handlers/dashboard'

const SignIn = input({
    email: v.string().required().email().lowercase(),
    password: v.password().required().min(1),
    remember: v.boolean(),
}).authorize(anyone)

export function create(_request: HttpRequest) {
    return view(() => html`<form method="post" action="/login">${csrfField()}</form>`)
}

export async function store(request: HttpRequest) {
    const form = await request.validate(SignIn)
    const key = `login:${form.email}|${request.ip}`
    const attempt = await rateLimit.hit(key, { perMinute: 5 })
    if (!attempt.allowed) {
        throw ValidationError.withMessages({ email: `Too many sign-in attempts. Try again in ${attempt.retryAfter} seconds.` })
    }
    await auth.attempt({ email: form.email, password: form.password }, { remember: form.remember === true })
    await rateLimit.clear(key)
    return auth.redirectIntended(dashboard.show)
}

export async function destroy(_request: HttpRequest) {
    await auth.logout()
    return redirect('/')
}
