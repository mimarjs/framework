import { attach, defineMail, mailLayout } from 'mimarjs/mail'
import { html } from 'mimarjs/view'

/** A named mailable with an inline logo and two files, queued on its own queue with retries. */
export const InvoicePaid = defineMail({
    name: 'invoices.paid',
    subject: (data: { invoice: string; total: number }) => `Invoice ${data.invoice} is paid`,
    view: (data, { embed }) =>
        mailLayout(html`<p><img src="${embed.path('resources/logo.png')}" alt="Logo"></p>
<p>We received ${data.total} for invoice ${data.invoice}.</p>`),
    attachments: (data) => [
        attach.storage(`invoices/${data.invoice}.pdf`, { name: `invoice-${data.invoice}.pdf` }),
        attach.data(`Paid: ${data.total}`, 'receipt.txt'),
    ],
    queue: 'mail',
    tries: 2,
})
