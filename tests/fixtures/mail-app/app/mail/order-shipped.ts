import { button, defineMail, mailLayout } from 'mimarjs/mail'
import { html } from 'mimarjs/view'

export const OrderShipped = defineMail({
    subject: (data: { orderId: number }) => `Order #${data.orderId} has shipped`,
    view: (data) =>
        mailLayout(html`<h1>Your order has shipped</h1>
<p>Order <strong>#${data.orderId}</strong> is on its way.</p>
${button(`https://shop.example.com/orders/${data.orderId}`, 'Track order')}`),
})
