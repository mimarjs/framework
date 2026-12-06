import { defineEvent } from 'mimarjs/events'

export const OrderPlaced = defineEvent<{ orderId: number; total: number }>('orders.placed')
