import { privateChannel } from 'mimarjs/broadcast'
import { defineEvent } from 'mimarjs/events'

export const OrderShipped = defineEvent<{ orderId: number; userId: number; trackingUrl: string }>('orders.shipped', {
    broadcast: {
        on: (order) => privateChannel(`orders.${order.orderId}`),
        with: (order) => ({ orderId: order.orderId, trackingUrl: order.trackingUrl }),
        as: 'OrderShipped',
    },
})
