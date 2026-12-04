import { now, today } from 'mimar'
import { type HttpRequest, json } from 'mimar/http'

export function show(_request: HttpRequest) {
    return json({ now: now(), today: today() })
}
