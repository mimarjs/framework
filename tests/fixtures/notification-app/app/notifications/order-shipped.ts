import { defineMail } from 'mimarjs/mail'
import { defineNotification } from 'mimarjs/notification'
import { html } from 'mimarjs/view'
import type { User } from '../models/user.ts'

const OrderShippedMail = defineMail({
    subject: (data: { orderId: number }) => `Order #${data.orderId} has shipped`,
    view: (data) => html`<p>Order #${data.orderId} is on its way.</p>`,
})

/** Queued, without a name: each recipient and channel is a job on the notifications queue. */
export const OrderShipped = defineNotification({
    via: ['mail', 'database'],
    mail: (_user: User, data: { orderId: number }) => OrderShippedMail.with(data),
    database: (_user, data) => ({ orderId: data.orderId }),
    queue: 'notifications',
    tries: 2,
})
