import { defineMail } from 'mimar/mail'
import { html } from 'mimar/view'

export const WelcomeAgain = defineMail({ name: 'welcome', subject: 'Welcome again', view: () => html`<p>Hello again.</p>` })
