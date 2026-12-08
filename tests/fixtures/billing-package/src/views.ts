import { type Html, html } from 'mimarjs/view'
import { vendorAsset } from 'mimarjs/routing'

/** A view the package renders, as a plain function: an application passes its own in the provider's options. */
export type InvoiceView = (invoice: { number: string; amount: number }) => Html

export const invoiceView: InvoiceView = (invoice) =>
    html`<link rel="stylesheet" href="${vendorAsset('billing', 'portal.css')}" />
        <h1>Invoice ${invoice.number}</h1>
        <p>${invoice.amount}</p>`
