import { defineMail } from 'mimarjs/mail'
import { html } from 'mimarjs/view'

export const WelcomeAgain = defineMail({ name: 'welcome', subject: 'Welcome again', view: () => html`<p>Hello again.</p>` })
