import { defineMail, mailLayout } from 'mimarjs/mail'
import { html } from 'mimarjs/view'

export const Welcome = defineMail({
    name: 'welcome',
    subject: 'Welcome',
    view: () => mailLayout(html`<p>Welcome aboard.</p>`),
})
