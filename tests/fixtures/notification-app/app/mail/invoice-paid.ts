import { defineMail, mailLayout } from 'mimarjs/mail'
import { html } from 'mimarjs/view'

export const InvoicePaidMail = defineMail({
    name: 'invoices.paid',
    subject: (data: { name: string; invoiceId: number; amount: string }) => `Invoice ${data.invoiceId} is paid`,
    view: (data) => mailLayout(html`<p>Thank you, ${data.name}. We received ${data.amount}.</p>`),
})
