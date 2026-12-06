import type { BroadcastChannel } from '../events/index.ts';
import type { HttpRequest, HttpResponse } from '../http/index.ts';
import type { BroadcastFake } from './fake.ts';
import { type SendOptions } from './manager.ts';
export declare const broadcast: Readonly<{
    /**
     * Broadcasts without an event's definition, through the queue like an event:
     * `await broadcast.send(privateChannel(`orders.${id}`), 'OrderShipped', { id })`.
     */
    send: (on: BroadcastChannel | readonly BroadcastChannel[], name: string, data?: object, options?: SendOptions) => Promise<void>;
    /** Records broadcasts instead of queueing them, for the rest of the test: `const broadcasts = broadcast.fake()`. */
    fake: () => BroadcastFake;
}>;
/** POST /broadcasting/auth: signs a subscription to a private or presence channel that routes/channels.ts allows. */
export declare function broadcastingAuth(request: HttpRequest<unknown>): Promise<HttpResponse<null>>;
