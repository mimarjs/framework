import { defineNotification } from 'mimarjs/notification'
import { InvoicePaidMail } from 'app/mail/invoice-paid'
import type { User } from 'app/models/user'

/** The notification the notifications guide sends. */
export const InvoicePaid = defineNotification({
    name: 'invoices.paid',
    via: (user: User) => (user.hasVerifiedEmail() ? ['mail', 'database'] : ['database']),
    mail: (user, data: { invoiceId: number; amount: string }) => InvoicePaidMail.with({ name: user.name, ...data }),
    database: (_user, data) => ({ invoiceId: data.invoiceId, amount: data.amount }),
})
