import { defineMail } from 'mimarjs/mail'
import { defineNotification, isOnDemand, type OnDemand } from 'mimarjs/notification'
import { html } from 'mimarjs/view'
import type { User } from '../models/user.ts'

const WelcomeMail = defineMail({
    subject: 'Welcome',
    view: (data: { name: string }) => html`<p>Welcome, ${data.name}.</p>`,
})

/** For users and for addresses given with notify.route(). */
export const Welcome = defineNotification({
    name: 'welcome',
    via: ['mail'],
    mail: (recipient: User | OnDemand) => WelcomeMail.with({ name: isOnDemand(recipient) ? 'there' : recipient.name }),
})
