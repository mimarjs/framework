import { listen } from 'mimarjs/events'
import { seen } from '../../seen.ts'
import { OrderPlaced } from '../events/orders.ts'

export const sendReceipt = listen(OrderPlaced, ({ orderId }) => {
    seen.push(`sendReceipt:${orderId}`)
})

export const notifyWarehouse = listen(OrderPlaced, async ({ orderId }) => {
    seen.push(`notifyWarehouse:${orderId}`)
})
