// The workflow proofs: defineWorkflow takes its input and output types from the handler, start and with take that
// input (and nothing when it takes none), a step gives what its function returns, a step that returns something that
// is not plain data (a model, a Date, a Map, an object with methods) is a type error, and the run.* values are typed.
import { column, Model } from 'mimarjs/model'
import {
    defineWorkflow,
    type PendingWorkflow,
    type Run,
    type Started,
    type Workflow,
    type WorkflowInput,
    type WorkflowOutput,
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

void starting
void steps
