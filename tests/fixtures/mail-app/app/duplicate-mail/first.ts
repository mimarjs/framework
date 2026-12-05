import { defineMail } from 'mimar/mail'
import { html } from 'mimar/view'

export const Welcome = defineMail({ name: 'welcome', subject: 'Welcome', view: () => html`<p>Hello.</p>` })
