import { defineEvent } from 'mimarjs/events'

export const OrderPlaced = defineEvent<{ orderId: number; total: number }>('orders.placed')
export const CacheCleared = defineEvent('cache.cleared')
