import { defineNotification } from 'mimarjs/notification'
import { InvoicePaidMail } from '../mail/invoice-paid.ts'
import type { User } from '../models/user.ts'

/** Sent at once: mail for users who want it, a stored row for everyone. */
export const InvoicePaid = defineNotification({
    name: 'invoices.paid',
    via: (user: User) => (user.wantsEmail ? ['mail', 'database'] : ['database']),
    mail: (user, data: { invoiceId: number; amount: string }) => InvoicePaidMail.with({ name: user.name, ...data }),
    database: (_user, data) => ({ invoiceId: data.invoiceId, amount: data.amount }),
})
