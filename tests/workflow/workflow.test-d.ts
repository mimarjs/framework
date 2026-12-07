// The workflow proofs: defineWorkflow takes its input and output types from the handler, start and with take that
// input (and nothing when it takes none), a step gives what its function returns, a step that returns something that
// is not plain data (a model, a Date, a Map, an object with methods) is a type error, the run.* values are typed, and a
// token made by defineToken types what a wait gives and what a resume takes, the run events' payloads, workflow.list()
// and workflow.retry() are typed, run.child() takes the child's input and gives its output, and app.runWorkflow() and
// workflow.fake() take a workflow's input and check its output.
import { listen } from 'mimarjs/events'
import { column, Model } from 'mimarjs/model'
import type { TestApplication, TestRun } from 'mimarjs/testing'
import {
    ChildWorkflowError,
    defineToken,
    defineWorkflow,
    type Inbox,
    type PendingWorkflow,
    type Run,
    RunCancelled,
    RunCompleted,
    RunFailed,
    type RunStatus,
    type RunSummary,
    type Started,
    type Workflow,
    type WorkflowInput,
    type WorkflowOutput,
    workflow,
} from 'mimarjs/workflow'
import { assertTrue, assertType, type Equal } from '../../src/support/index.ts'

class User extends Model('users', { id: column.id(), email: column.string() }) {}

const OnboardUser = defineWorkflow('users.onboard', async (run, input: { userId: number }) => {
    const welcomed = await run.step('send welcome email', () => `welcomed ${input.userId}`)
    assertType<string>(welcomed)
    return { welcomed }
})
const Cleanup = defineWorkflow('cleanup', async (run) => {
    await run.step('clean', () => undefined)
})

assertTrue<Equal<typeof OnboardUser, Workflow<{ userId: number }, { welcomed: string }>>>()
assertTrue<Equal<WorkflowInput<typeof OnboardUser>, { userId: number }>>()
assertTrue<Equal<WorkflowOutput<typeof OnboardUser>, { welcomed: string }>>()
assertTrue<Equal<typeof Cleanup, Workflow<void, void>>>()

async function starting() {
    assertType<Started>(await OnboardUser.start({ userId: 1 }))
    await OnboardUser.start({ userId: 1 }, { unique: 'user:1', delay: '5 minutes', queue: 'workflows', attributes: { plan: 'pro' } })
    // @ts-expect-error the input is required
    await OnboardUser.start()
    // @ts-expect-error and checked
    await OnboardUser.start({ userId: '1' })
    // @ts-expect-error attributes are strings, numbers or booleans
    await OnboardUser.start({ userId: 1 }, { attributes: { tags: ['a'] } })
    await Cleanup.start()
    await Cleanup.start(undefined, { delay: '1 hour' })
    assertType<PendingWorkflow<{ userId: number }, { welcomed: string }>>(OnboardUser.with({ userId: 1 }))
    // @ts-expect-error with takes the input too
    OnboardUser.with()
    await Cleanup.with().start({ unique: 'cleanup' })
}

async function steps(run: Run, user: User) {
    assertType<number>(await run.step('count', () => 42))
    assertType<{ id: number; tags: string[] }>(await run.step('load', async () => ({ id: 1, tags: ['a'] })))
    assertType<void>(await run.step('notify', async () => {}))
    assertType<Temporal.Instant>(await run.step('when', () => Temporal.Now.instant()))
    assertType<unknown[]>(await run.step('rows', async (): Promise<unknown[]> => []))
    assertType<number>(await run.step('charge', (step) => step.attempt, { tries: 5, backoff: ['10s', '1 minute'], timeout: '2 minutes' }))
    // @ts-expect-error a model is not plain data: return its id or attributes
    await run.step('user', () => user)
    // @ts-expect-error nor is a Date: use a Temporal value
    await run.step('date', () => new Date())
    // @ts-expect-error nor is a Map
    await run.step('map', async () => new Map<string, number>())
    // @ts-expect-error nor an object with methods
    await run.step('object', () => ({ id: 1, greet: () => 'hi' }))
    assertType<Temporal.Instant>(await run.now())
    assertType<number>(await run.random())
    assertType<string>(await run.uuid())
    await run.setAttributes({ plan: 'pro', seats: 3, trial: false })
    // @ts-expect-error a step needs a name
    await run.step(() => 1)
}

defineWorkflow('hooked', async (_run, input: { orderId: number }) => input.orderId, {
    failed: (input, error) => {
        assertType<{ orderId: number }>(input)
        assertType<Error>(error)
    },
    queue: 'workflows',
})

const surveyAnswered = defineToken<{ score: number }>('survey-answered')

async function signals(run: Run) {
    const answered = await run.waitFor(surveyAnswered(42))
    assertTrue<Equal<typeof answered, { score: number }>>()
    const maybe = await run.waitFor(surveyAnswered(42), { timeout: '3 days' })
    assertTrue<Equal<typeof maybe, { score: number } | null>>()
    const untyped = await run.waitFor('orders.42.approval')
    assertTrue<Equal<typeof untyped, unknown>>()
    const replies = run.inbox<string>('tickets.7.replies')
    assertTrue<Equal<typeof replies, Inbox<string>>>()
    const reply = await replies.next()
    assertTrue<Equal<typeof reply, string>>()
    const late = await replies.next({ timeout: '1 day' })
    assertTrue<Equal<typeof late, string | null>>()
    await run.sleep('3 days')
    await run.sleep('1 hour', 'cooling off')
    await run.sleepUntil(Temporal.Now.instant())
    // @ts-expect-error a sleep takes a duration
    await run.sleep('soon')
    await workflow.resume(surveyAnswered(42), { score: 9 })
    // @ts-expect-error the value is the token's type
    await workflow.resume(surveyAnswered(42), { score: 'nine' })
    await workflow.resume('orders.42.approval', { anything: true })
    workflow.resumeUrl(surveyAnswered(42), { score: 9 }, { expires: '7 days' })
    // @ts-expect-error a resume URL's value is the token's type too
    workflow.resumeUrl(surveyAnswered(42), 9)
    await OnboardUser.start({ userId: 1 }, { claim: [surveyAnswered(1), 'users.1.verified'] })
}

async function operations() {
    const runs = await workflow.list({ status: 'failed', name: 'users.onboard', attributes: { tenant: 'acme' }, limit: 10 })
    assertTrue<Equal<typeof runs, RunSummary[]>>()
    assertTrue<Equal<(typeof runs)[number]['status'], RunStatus>>()
    // @ts-expect-error a status is one of the run statuses
    await workflow.list({ status: 'done' })
    const retried = await workflow.retry('01ARZ3NDEKTSV4RRFFQ69G5FAV')
    assertTrue<Equal<typeof retried, boolean>>()
    listen(RunCompleted, (payload) => assertTrue<Equal<typeof payload, { readonly runId: string; readonly workflow: string }>>())
    listen(RunFailed, ({ error }) => assertType<string>(error))
    listen(RunCancelled, ({ reason }) => assertTrue<Equal<typeof reason, string | null>>())
}

async function children(run: Run) {
    const child = await run.child(OnboardUser, { userId: 1 })
    assertTrue<Equal<typeof child, { welcomed: string }>>()
    await run.child(OnboardUser, { userId: 2 }, 'onboard the second user')
    // @ts-expect-error the child's input is its workflow's
    await run.child(OnboardUser, { userId: 'one' })
    const cleaned = await run.child(Cleanup)
    assertTrue<Equal<typeof cleaned, void>>()
    try {
        await run.child(Cleanup, undefined, 'clean again')
    } catch (error) {
        if (error instanceof ChildWorkflowError) assertTrue<Equal<typeof error.ended, 'failed' | 'cancelled'>>()
    }
}

async function testing(app: TestApplication) {
    const run = await app.runWorkflow(OnboardUser, { userId: 1 }, { steps: { 'send welcome email': 'stubbed' }, claim: ['x'] })
    assertTrue<Equal<typeof run, TestRun<{ welcomed: string }>>>()
    run.assertCompleted({ welcomed: 'welcomed 1' }).assertStepRan('send welcome email').assertSleeping()
    // @ts-expect-error the output is the workflow's
    run.assertCompleted({ welcomed: 1 })
    await run.resume(surveyAnswered(1), { score: 9 })
    // @ts-expect-error the value is the token's type
    await run.resume(surveyAnswered(1), { score: 'nine' })
    // @ts-expect-error the workflow takes an input
    await app.runWorkflow(OnboardUser)
    await app.runWorkflow(Cleanup)
    const started = workflow.fake([OnboardUser])
    started.assertStarted(OnboardUser, (input) => input.userId === 1)
    // @ts-expect-error the input is the workflow's
    started.assertStarted(OnboardUser, (input) => input.email === 'a')
    assertTrue<Equal<ReturnType<typeof started.started<typeof OnboardUser>>[number]['input'], { userId: number }>>()
}

void starting
void steps
void signals
void operations
void children
void testing
