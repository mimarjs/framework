import { mail } from 'mimarjs/mail'
import { defineToken, defineWorkflow, workflow } from 'mimarjs/workflow'
import { ExpenseApproval } from 'app/mail/expense-approval'

/** The workflow and token the workflows guide waits on. */
export const expenseDecided = defineToken<{ approved: boolean }>('expenses.decided')

export const ApproveExpense = defineWorkflow('expenses.approve', async (run, input: { expenseId: number; manager: string }) => {
    const decided = expenseDecided(input.expenseId)
    await run.step('ask the manager', async () => {
        await mail.to(input.manager).send(
            ExpenseApproval.with({
                expenseId: input.expenseId,
                approveUrl: workflow.resumeUrl(decided, { approved: true }, { expires: '7 days' }),
                rejectUrl: workflow.resumeUrl(decided, { approved: false }, { expires: '7 days' }),
            }),
        )
    })
    const decision = await run.waitFor(decided, { timeout: '7 days' })
    if (decision === null) return { status: 'expired' }
    return { status: decision.approved ? 'approved' : 'rejected' }
})
