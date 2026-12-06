import { passwords } from 'mimarjs/auth'
import { back, type HttpRequest, redirect, view } from 'mimarjs/http'
import { anyone, input, v } from 'mimarjs/validation'
import { html } from 'mimarjs/view'

const ForgotPassword = input({ email: v.string().required().email() }).authorize(anyone)
const ResetPassword = input({
    token: v.string().required(),
    email: v.string().required().email(),
    password: v.password().required().confirmed(),
}).authorize(anyone)

export function create(_request: HttpRequest) {
    return view(() => html`<h1>Forgot your password?</h1>`)
}

export async function send(request: HttpRequest) {
    const form = await request.validate(ForgotPassword)
    await passwords.sendResetLink(form.email, edit)
    return back().with('status', 'If an account has that address, a reset link is on its way.')
}

export async function edit(request: HttpRequest<{ token: string }>) {
    const { email } = await request.query({ email: v.string() })
    const valid = email !== null && (await passwords.validate(email, request.param('token'))) !== null
    return view(() => html`<h1>${valid ? 'Choose a new password' : 'This link no longer works'}</h1>`)
}

export async function update(request: HttpRequest) {
    await passwords.reset(await request.validate(ResetPassword))
    return redirect('/login').with('status', 'Your password has been changed.')
}
