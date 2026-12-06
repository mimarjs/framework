import { privateChannel } from 'mimarjs/broadcast'
import { defineEvent } from 'mimarjs/events'

/** The event the Inertia guide's live prop listens for. */
export const OrderStatusChanged = defineEvent<{ orderId: number }>('orders.status-changed', {
    broadcast: { on: ({ orderId }) => privateChannel(`orders.${orderId}`) },
})
