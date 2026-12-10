import { resolve } from 'mimarjs'
import { type HttpRequest, html, json } from 'mimarjs/http'
import { anyone, input, v } from 'mimarjs/validation'
import { BillingClient } from './client.ts'
import type { InvoiceView } from './views.ts'

const Charge = input({ amount: v.number().required(), invoice: v.string().rule('invoiceNumber') }).authorize(anyone)

/** The portal page; exported, so the application links to it with route(portal). */
export async function portal(_request: HttpRequest) {
    const client = resolve(BillingClient)
    return json({ currency: client.currency, charges: client.charges.length })
}

/** A charge the gateway declined answers 402, through the renderer the provider registers. */
export async function charge(request: HttpRequest) {
    const { amount } = await request.validate(Charge)
    resolve(BillingClient).charge(1, amount)
    return json({ charged: amount })
}

/** The gateway's webhook: outside the web group, so it needs no session or CSRF token. */
export async function webhook(_request: HttpRequest) {
    return json({ received: true })
}

/** Renders an invoice with the view the provider was given. */
export function invoicePage(view: InvoiceView) {
    return async (_request: HttpRequest) => html(view({ number: 'INV-1', amount: 4200 }))
}
