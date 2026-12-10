import type { HttpRequest } from 'mimarjs/http'
import { socialite } from 'mimarjs/socialite'

/** Sends the user to the provider. */
export function create(request: HttpRequest<{ provider: string }>) {
    return socialite.driver(request.param('provider')).redirect()
}

/** Where the provider sends the user back. */
export async function store(request: HttpRequest<{ provider: string }>) {
    await socialite.driver(request.param('provider')).user()
    return socialite.driver(request.param('provider')).redirect()
}
