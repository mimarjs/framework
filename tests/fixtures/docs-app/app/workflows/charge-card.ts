import { http } from 'mimarjs/http-client'
import { defineWorkflow, PermanentFailure } from 'mimarjs/workflow'

/** The workflow the workflows guide retries and uses as a child. */
export const ChargeCard = defineWorkflow('orders.charge-card', async (run, input: { orderId: number; amount: number }) => {
    const charge = await run.step(
        'charge the card',
        async (step) => {
            const response = await http.post('https://payments.example.com/charges', {
                json: { order: input.orderId, amount: input.amount },
                headers: { 'Idempotency-Key': step.key },
            })
            if (response.status === 402) throw new PermanentFailure('The card was declined.')
            return response.throw().json<{ chargeId: string }>()
        },
        { tries: 5, backoff: ['10s', '1 minute', '10 minutes'], timeout: '30s' },
    )
    return charge
})
