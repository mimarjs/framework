// The mail proofs: `.with()` takes the data the view declares (and nothing when it declares none), the subject and
// text functions see the same data, send takes a mailable with its data, not a mailable alone, the view's second
// argument embeds images, attachments are attach.*() files, and queue() and later() take a delay as a duration or an
// instant.
import { attach, defineMail, type Mail, type Mailable, mail, mailLayout, type QueuedMail, type SentMail } from 'mimarjs/mail'
import { html } from 'mimarjs/view'
import { assertTrue, assertType, type Equal } from '../../src/support/index.ts'

const OrderShipped = defineMail({
    subject: (data: { orderId: number }) => `Order #${data.orderId} has shipped`,
    view: (data) => mailLayout(html`<p>${data.orderId}</p>`),
    text: (data) => `Order ${data.orderId.toFixed(0)}`,
})
const Welcome = defineMail({ subject: 'Welcome', view: () => html`<p>Hi</p>` })
declare const user: { readonly id: number; readonly email: string; readonly name: string }

assertTrue<Equal<typeof OrderShipped, Mail<{ orderId: number }>>>()

assertType<Mailable<{ orderId: number }>>(OrderShipped.with({ orderId: 1 }))
// @ts-expect-error the data is required
OrderShipped.with()
// @ts-expect-error and checked
OrderShipped.with({ orderId: '1' })
Welcome.with()

async function sending() {
    await mail
        .to('ada@example.com')
        .cc(['a@example.com', { address: 'b@example.com', name: 'B' }])
        .send(OrderShipped.with({ orderId: 1 }))
    await mail.to(user).send(Welcome.with())
    // @ts-expect-error send takes the mailable with its data
    await mail.to('ada@example.com').send(Welcome)
    // @ts-expect-error a number is not a recipient
    mail.to(42)

    const fake = mail.fake()
    fake.assertSent(OrderShipped, (message) => message.data.orderId === 1)
    // @ts-expect-error the predicate sees the mailable's data
    fake.assertSent(OrderShipped, (message) => message.data.missing === 1)
    assertType<SentMail<{ orderId: number }>[]>(fake.sent(OrderShipped))
}

defineMail({
    subject: (data: { name: string }) => data.name,
    // @ts-expect-error a view returns html`…`, not a string
    view: (data) => `<p>${data.name}</p>`,
})

const InvoicePaid = defineMail({
    name: 'invoices.paid',
    subject: (data: { invoice: string }) => `Invoice ${data.invoice}`,
    view: (data, { embed }) => {
        assertType<string>(embed.path('resources/logo.png'))
        // @ts-expect-error embed.data takes bytes
        embed.data('text', 'logo.png')
        return html`<img src="${embed.storage(`logos/${data.invoice}.png`)}" alt="">`
    },
    attachments: (data) => [attach.storage(`invoices/${data.invoice}.pdf`), attach.data('Paid', 'receipt.txt', 'text/plain')],
    queue: 'mail',
    tries: 3,
    backoff: ['10 seconds', '1 minute'],
})

defineMail({
    subject: 'Report',
    view: () => html`<p>Hi</p>`,
    // @ts-expect-error attachments are attach.*() files, not paths
    attachments: () => ['report.pdf'],
})

async function queueing() {
    assertType<string | null>(await mail.to('ada@example.com').queue(InvoicePaid.with({ invoice: 'A-1' })))
    await mail.to('ada@example.com').later('10 minutes', InvoicePaid.with({ invoice: 'A-1' }))
    await mail.to('ada@example.com').later(Temporal.Now.instant().add({ hours: 1 }), Welcome.with())
    // @ts-expect-error later() takes the delay first
    await mail.to('ada@example.com').later(Welcome.with(), '10 minutes')

    const fake = mail.fake()
    fake.assertQueued(InvoicePaid, (message) => message.data.invoice === 'A-1' && message.delay === 0)
    assertType<QueuedMail<{ invoice: string }>[]>(fake.queued(InvoicePaid))
    assertType<boolean>(fake.sent(InvoicePaid)[0]!.hasAttachment('receipt.txt', 'text/plain'))
}

export { queueing, sending }
