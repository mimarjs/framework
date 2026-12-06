// The mail proofs: `.with()` takes the data the view declares (and nothing when it declares none), the subject and
// text functions see the same data, and send takes a mailable with its data, not a mailable alone.
import { defineMail, type Mail, type Mailable, mail, mailLayout, type SentMail } from 'mimarjs/mail'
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

export { sending }
