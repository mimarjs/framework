import { defineMail, mailLayout } from 'mimar/mail'
import { html } from 'mimar/view'

export const Welcome = defineMail({
    name: 'welcome',
    subject: 'Welcome',
    view: () => mailLayout(html`<p>Welcome aboard.</p>`),
})
