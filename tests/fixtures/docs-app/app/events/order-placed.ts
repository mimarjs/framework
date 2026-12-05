import { defineEvent } from 'mimar/events'

export const OrderPlaced = defineEvent<{ orderId: number; total: number }>('orders.placed')
