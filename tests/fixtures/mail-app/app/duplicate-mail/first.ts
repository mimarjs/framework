import { defineMail } from 'mimarjs/mail'
import { html } from 'mimarjs/view'

export const Welcome = defineMail({ name: 'welcome', subject: 'Welcome', view: () => html`<p>Hello.</p>` })
