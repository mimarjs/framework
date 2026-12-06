// The `broadcast` helper: broadcasting without an event's definition, and the fake. Events that broadcast are dispatched
// from their definitions (`OrderShipped.dispatch(…)`). Also the auth endpoint's handler, which the application
// registers at POST /broadcasting/auth when it has a channels file.
import type { BroadcastChannel } from '../events/index.ts'
import type { HttpRequest, HttpResponse } from '../http/index.ts'
import { currentApplication } from '../scope/index.ts'
import type { BroadcastFake } from './fake.ts'
import { BroadcastManager, type SendOptions } from './manager.ts'

export const broadcast = Object.freeze({
    /**
     * Broadcasts without an event's definition, through the queue like an event:
     * `await broadcast.send(privateChannel(`orders.${id}`), 'OrderShipped', { id })`.
     */
    send: (on: BroadcastChannel | readonly BroadcastChannel[], name: string, data?: object, options?: SendOptions): Promise<void> =>
        currentApplication('broadcast.send()').resolve(BroadcastManager).send(on, name, data, options),
    /** Records broadcasts instead of queueing them, for the rest of the test: `const broadcasts = broadcast.fake()`. */
    fake: (): BroadcastFake => currentApplication('broadcast.fake()').resolve(BroadcastManager).fake(),
})

/** POST /broadcasting/auth: signs a subscription to a private or presence channel that routes/channels.ts allows. */
export function broadcastingAuth(request: HttpRequest<unknown>): Promise<HttpResponse<null>> {
    return currentApplication('POST /broadcasting/auth').resolve(BroadcastManager).authorize(request)
}
