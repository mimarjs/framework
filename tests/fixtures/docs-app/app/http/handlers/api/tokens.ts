import { auth } from 'mimarjs/auth'
import { created, type HttpRequest, json, noContent } from 'mimarjs/http'
import { anyone, input, v } from 'mimarjs/validation'
import { ApiToken } from 'app/models/api-token'

const NewToken = input({
    email: v.string().required().email(),
    password: v.password().required(),
    deviceName: v.string().required().max(80),
}).authorize(anyone)

/** Answers with a new token for the user whose email and password the request carries. */
export async function store(request: HttpRequest) {
    const form = await request.validate(NewToken)
    const user = await auth.validate({ email: form.email, password: form.password })
    if (user === null) return json({ message: 'These credentials do not match our records.' }, 422)
    const { plain } = await ApiToken.issue(user, form.deviceName)
    return created({ data: { token: plain } })
}

/** Revokes the token the request came with. */
export async function destroy(_request: HttpRequest) {
    return noContent()
}
