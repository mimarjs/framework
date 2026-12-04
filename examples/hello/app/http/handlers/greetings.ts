import { abort, now, resolve } from 'mimar'
import { created, type HttpRequest, json, noContent } from 'mimar/http'
import { route } from 'mimar/routing'
import { GreetingStore } from 'app/services/greeting-store'

export function index(_request: HttpRequest) {
    return json({ data: resolve(GreetingStore).all() })
}

export function show(request: HttpRequest<{ greeting: string }>) {
    const greeting = resolve(GreetingStore).find(request.paramInt('greeting')) ?? abort(404, 'There is no such greeting.')
    return json({ data: greeting })
}

export async function store(request: HttpRequest) {
    // Validation arrives with the next version of Mimar; until then the body is read and checked by hand.
    const body = await request.json<{ name?: unknown }>()
    if (typeof body?.name !== 'string' || body.name.trim() === '' || body.name.length > 100) {
        abort(422, 'The name is required and must be at most 100 characters.')
    }
    const greeting = resolve(GreetingStore).add(body.name.trim(), now())
    return created({ data: greeting }, route(show, { greeting: greeting.id }))
}

export function destroy(request: HttpRequest<{ greeting: string }>) {
    if (!resolve(GreetingStore).remove(request.paramInt('greeting'))) abort(404, 'There is no such greeting.')
    return noContent()
}
