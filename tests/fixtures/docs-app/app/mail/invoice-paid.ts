import { button, defineMail, mailLayout } from 'mimarjs/mail'
import { html } from 'mimarjs/view'

/** The mailable the notifications guide sends. */
export const InvoicePaidMail = defineMail({
    subject: (data: { name: string; invoiceId: number; amount: string }) => `Invoice ${data.invoiceId} is paid`,
    view: (data) =>
        mailLayout(html`<p>Thank you, ${data.name}. We received ${data.amount}.</p>
${button(`https://shop.example.com/invoices/${data.invoiceId}`, 'View the invoice')}`),
})
