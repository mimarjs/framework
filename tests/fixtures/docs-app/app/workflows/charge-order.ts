import { http } from 'mimarjs/http-client'
import { defineToken, defineWorkflow } from 'mimarjs/workflow'

/** The token and workflow the workflows guide claims early and tests. */
export const paymentSettled = defineToken<{ paid: boolean }>('payments.settled')

export const ChargeOrder = defineWorkflow('orders.charge', async (run, input: { orderId: number }) => {
    const charge = await run.step('charge the card', async (step) => {
        const response = await http.post('https://payments.example.com/charges', {
            json: { order: input.orderId },
            headers: { 'Idempotency-Key': step.key },
        })
        return response.throw().json<{ chargeId: string }>()
    })
    const settled = await run.waitFor(paymentSettled(input.orderId), { timeout: '2 days' })
    return { chargeId: charge.chargeId, paid: settled?.paid ?? false }
})
