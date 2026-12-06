import { defineEvent } from 'mimarjs/events'
import { privateChannel } from 'mimarjs/broadcast'

/** Broadcast on the order's private channel, as OrderShipped, without the user's id. */
export const OrderShipped = defineEvent<{ orderId: number; userId: number; trackingUrl: string }>('orders.shipped', {
    broadcast: {
        on: (payload) => privateChannel(`orders.${payload.orderId}`),
        with: (payload) => ({ orderId: payload.orderId, trackingUrl: payload.trackingUrl }),
        as: 'OrderShipped',
    },
})
