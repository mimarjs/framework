import { authVia } from 'mimar/auth'
import { ApiToken } from 'app/models/api-token'

export function apiToken(ability?: string) {
    return authVia(async function apiToken(request) {
        const token = request.bearerToken()
        return token === null ? null : ApiToken.findUser(token, ability)
    })
}
