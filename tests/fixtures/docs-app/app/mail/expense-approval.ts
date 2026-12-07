import { button, defineMail, mailLayout } from 'mimarjs/mail'
import { html } from 'mimarjs/view'

/** The mailable the workflows guide sends a manager, with links that resume the run. */
export const ExpenseApproval = defineMail({
    subject: (data: { expenseId: number; approveUrl: string; rejectUrl: string }) => `Expense #${data.expenseId} needs your approval`,
    view: (data) =>
        mailLayout(html`<h1>Expense #${data.expenseId}</h1>
${button(data.approveUrl, 'Approve')}
<p><a href="${data.rejectUrl}">Reject</a></p>`),
})
