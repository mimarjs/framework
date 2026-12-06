import { now } from 'mimarjs'
import { authVia } from 'mimarjs/auth'
import { ApiToken } from 'app/models/api-token'

/** Signs in the token's user, for this request alone; with an ability, only when the token may do it. */
export function apiToken(ability?: string) {
    return authVia(async function apiToken(request) {
        const plain = request.bearerToken()
        const token = plain === null ? null : await ApiToken.findByPlainToken(plain)
        if (token === null || (ability !== undefined && !token.can(ability))) return null
        await token.update({ lastUsedAt: now() })
        return token.user
    })
}
