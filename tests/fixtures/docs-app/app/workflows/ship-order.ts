import { http } from 'mimarjs/http-client'
import { mail } from 'mimarjs/mail'
import { defineWorkflow } from 'mimarjs/workflow'
import { OrderShipped } from 'app/mail/order-shipped'
import { Order } from 'app/models/order'
import { User } from 'app/models/user'

/** The workflow the workflows guide runs. */
export const ShipOrder = defineWorkflow('orders.ship', async (run, input: { orderId: number }) => {
    const label = await run.step('buy a shipping label', async (step) => {
        const response = await http.post('https://shipping.example.com/labels', {
            json: { order: input.orderId },
            headers: { 'Idempotency-Key': step.key },
        })
        return response.throw().json<{ trackingUrl: string }>()
    })
    await run.step('mark the order shipped', async () => {
        await Order.query().where('id', input.orderId).update({ status: 'shipped', trackingUrl: label.trackingUrl })
    })
    await run.step('email the customer', async () => {
        const order = await Order.findOrFail(input.orderId)
        const user = await User.findOrFail(order.userId)
        await mail.to(user).send(OrderShipped.with({ orderId: order.id, url: label.trackingUrl }))
    })
    return { trackingUrl: label.trackingUrl }
})
