import { button, defineMail, mailLayout } from 'mimarjs/mail'
import { html } from 'mimarjs/view'

/** The mailable the mail guide sends. */
export const OrderShipped = defineMail({
    subject: (data: { orderId: number; url: string }) => `Order #${data.orderId} has shipped`,
    view: (data) =>
        mailLayout(html`<h1>Your order has shipped</h1>
<p>Order #${data.orderId} is on its way.</p>
${button(data.url, 'Track your order')}`),
})
