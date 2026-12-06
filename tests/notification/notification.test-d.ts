// The notification proofs: the data's type comes from the channel functions and `.with()` enforces it, `via` may only
// name channels the notification has a function for (and channels that exist), `notify` takes recipients of the type
// the functions declare, `notify.route()` takes only notifications whose functions accept an OnDemand recipient, and
// the fake's predicates see the data. The `sms` channel is added to NotificationChannels by notification.test.ts.
import { privateChannel } from 'mimarjs/broadcast'
import { defineMail, type Mailable } from 'mimarjs/mail'
import type { Paginator } from 'mimarjs/model'
import {
    type DatabaseNotification,
    defineNotification,
    type Notification,
    type NotificationMessage,
    notifications,
    notify,
    type OnDemand,
    type SentNotification,
} from 'mimarjs/notification'
import { html } from 'mimarjs/view'
import { assertTrue, assertType, type Equal } from '../../src/support/index.ts'

declare const user: User
declare const users: readonly User[]
interface User {
    readonly id: number
    readonly name: string
    readonly email: string
    readonly wantsEmail: boolean
}

const PaidMail = defineMail({
    subject: (data: { name: string; invoiceId: number; amount: string }) => `Invoice ${data.invoiceId}`,
    view: (data) => html`<p>${data.name}</p>`,
})

// The spec's shape: the recipient from via, the data from the one function that declares it.
const InvoicePaid = defineNotification({
    name: 'invoices.paid',
    via: (user: User) => (user.wantsEmail ? ['mail', 'database'] : ['database']),
    mail: (user, data: { invoiceId: number; amount: string }) => PaidMail.with({ name: user.name, ...data }),
    database: (_user, data) => ({ invoiceId: data.invoiceId, amount: data.amount }),
    queue: true,
})
assertTrue<Equal<typeof InvoicePaid, Notification<User, { invoiceId: number; amount: string }>>>()
assertType<NotificationMessage<User, { invoiceId: number; amount: string }>>(InvoicePaid.with({ invoiceId: 1, amount: '1.00' }))
// @ts-expect-error the data is required
InvoicePaid.with()
// @ts-expect-error and checked
InvoicePaid.with({ invoiceId: '1', amount: '1.00' })

// @ts-expect-error via names database, which has no function
defineNotification({
    via: (_user: User) => ['mail', 'database'],
    mail: (user: User, data: { invoiceId: number }) => PaidMail.with({ name: user.name, invoiceId: data.invoiceId, amount: '' }),
})
defineNotification({
    // @ts-expect-error push is not a channel
    via: ['push'],
    database: () => ({}),
})
defineNotification({
    via: ['database'],
    // @ts-expect-error a database function returns the row's data, an object
    database: () => 'paid',
})
defineNotification({
    via: ['mail'],
    // @ts-expect-error a mail function returns a mailable with its data
    mail: () => ({ subject: 'Paid' }),
})

// A channel a provider added, here sms (declared in notification.test.ts).
const Code = defineNotification({ via: ['sms'], sms: (_user: User, data: { code: string }) => ({ text: data.code }) })
defineNotification({
    via: ['sms'],
    // @ts-expect-error sms delivers { text }
    sms: () => ({ body: 'x' }),
})

const Welcome = defineNotification({
    via: ['mail'],
    mail: (recipient: User | OnDemand) =>
        PaidMail.with({ name: 'routes' in recipient ? 'there' : recipient.name, invoiceId: 0, amount: '' }),
})
assertType<Mailable<{ name: string; invoiceId: number; amount: string }>>(PaidMail.with({ name: '', invoiceId: 0, amount: '' }))

// The broadcast channel: the data browsers receive, an object, with the same data type as the other channels.
const Broadcast = defineNotification({
    name: 'invoices.broadcast',
    via: ['database', 'broadcast'],
    database: (_user: User, data: { invoiceId: number }) => ({ invoiceId: data.invoiceId }),
    broadcast: (_user, data) => ({ invoiceId: data.invoiceId }),
})
assertTrue<Equal<typeof Broadcast, Notification<User, { invoiceId: number }>>>()
defineNotification({
    via: ['broadcast'],
    // @ts-expect-error browsers receive an object
    broadcast: () => 'paid',
})

async function sending() {
    await notify(user, InvoicePaid.with({ invoiceId: 1, amount: '1.00' }))
    await notify(users, InvoicePaid.with({ invoiceId: 1, amount: '1.00' }))
    await notify(user, Code.with({ code: '123456' }))
    // @ts-expect-error a recipient of another type
    await notify({ email: 'ada@example.com' }, InvoicePaid.with({ invoiceId: 1, amount: '1.00' }))
    // @ts-expect-error notify takes the notification with its data
    await notify(user, InvoicePaid)

    await notify.route({ mail: 'billing@example.com' }, Welcome.with())
    await notify.route({ broadcast: [privateChannel('orders.1'), 'announcements'] }, Welcome.with())
    // @ts-expect-error broadcast routes are channels
    await notify.route({ broadcast: 1 }, Welcome.with())
    // @ts-expect-error InvoicePaid's functions take a User, not an OnDemand recipient
    await notify.route({ mail: 'billing@example.com' }, InvoicePaid.with({ invoiceId: 1, amount: '1.00' }))

    const fake = notify.fake()
    fake.assertSentTo(user, InvoicePaid, (data, channels) => data.invoiceId === 1 && channels.includes('mail'))
    // @ts-expect-error the predicate sees the notification's data
    fake.assertSentTo(user, InvoicePaid, (data) => data.missing === 1)
    fake.assertSentOnDemand(Welcome, (_data, _channels, routes) => routes.mail === 'billing@example.com')
    assertType<SentNotification<User, { invoiceId: number; amount: string }>[]>(fake.sent(InvoicePaid))

    const page = await notifications.for(user).unread().latest().paginate(20)
    assertType<Paginator<DatabaseNotification>>(page)
    assertType<Readonly<Record<string, unknown>>>(page.data[0]!.data)
    assertType<number>(await notifications.for(user).markAsRead('all'))
}

export { sending }
