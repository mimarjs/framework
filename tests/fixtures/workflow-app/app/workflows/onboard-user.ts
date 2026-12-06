import { defineWorkflow } from 'mimarjs/workflow'

export const OnboardUser = defineWorkflow('users.onboard', async (run, input: { userId: number }) => {
    const welcomed = await run.step('send welcome email', () => `welcomed ${input.userId}`)
    const projects = await run.step('count projects', () => input.userId % 2)
    if (projects === 0) await run.step('send tips', () => undefined)
    return { welcomed, projects }
})
