// Testing workflows: app.runWorkflow() runs a run in the test's process and advances it when the test says, with
// assertions on how it stands; results given for steps; workflow.fake() records starts instead of running them.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { Application } from 'mimarjs'
import { createTestApp, type TestApplication } from 'mimarjs/testing'
import { type AnyWorkflow, defineToken, defineWorkflow, StepResultError, workflow } from 'mimarjs/workflow'

const basePath = join(import.meta.dirname, '..', 'fixtures', 'workflow-app')

function boot(workflows: readonly AnyWorkflow[]): Promise<TestApplication> {
    return createTestApp(Application.configure({ basePath }).create(), {
        env: { LOG_CHANNEL: 'null' },
        register: (app) => app.add(...workflows),
    })
}

const answered = defineToken<{ score: number }>('testing.survey-answered')
const world = { sent: [] as string[], projects: 0, failures: 0 }

const Onboard = defineWorkflow('testing.onboard', async (run, input: { userId: number }) => {
    await run.step('send welcome email', () => void world.sent.push(`welcome ${input.userId}`))
    await run.sleep('3 days')
    const projects = await run.step('count projects', () => world.projects)
    if (projects === 0) await run.step('send tips', () => void world.sent.push(`tips ${input.userId}`))
    const reply = await run.waitFor(answered(input.userId), { timeout: '7 days' })
    return { answered: reply !== null, score: reply?.score ?? null }
})

const Flaky = defineWorkflow('testing.flaky', async (run) => {
    await run.step(
        'call the CRM',
        () => {
            world.failures += 1
            throw new Error('The CRM is busy.')
        },
        { tries: 2, backoff: '10s' },
    )
})

const Plain = defineWorkflow('testing.plain', async (run) => run.step('one', () => 1))

function reset(): void {
    world.sent = []
    world.projects = 0
    world.failures = 0
}

describe('app.runWorkflow()', () => {
    test('advances a run until it waits; a sleep ends when the clock passes it, and a resume moves it on', async () => {
        reset()
        const app = await boot([Onboard])
        app.freezeTime()
        const run = await app.runWorkflow(Onboard, { userId: 7 })
        run.assertSleeping().assertStepRan('send welcome email').assertStepNotRan('count projects')
        assert.deepEqual(world.sent, ['welcome 7'])

        app.travel('3 days')
        await run.advance()
        run.assertWaitingFor(answered(7)).assertStepRan('send tips')

        await run.resume(answered(7), { score: 9 })
        run.assertCompleted({ answered: true, score: 9 }).assertStepRanTimes('send welcome email', 1)
        assert.deepEqual(world.sent, ['welcome 7', 'tips 7'])
        assert.equal(run.info?.status, 'completed')
        await app.app.close()
    })

    test('a wait times out when the clock passes its timeout', async () => {
        reset()
        world.projects = 2
        const app = await boot([Onboard])
        app.freezeTime()
        const run = await app.runWorkflow(Onboard, { userId: 8 })
        app.travel('3 days')
        await run.advance()
        run.assertWaitingFor('testing.survey-answered.8').assertStepNotRan('send tips')
        app.travel('7 days')
        await run.advance()
        run.assertCompleted({ answered: false, score: null })
        await app.app.close()
    })

    test('steps given results are recorded after no tries, and their functions never run', async () => {
        reset()
        const app = await boot([Onboard])
        app.freezeTime()
        const run = await app.runWorkflow(Onboard, { userId: 9 }, { steps: { 'send welcome email': null, 'count projects': 3 } })
        app.travel('3 days')
        await run.advance()
        run.assertStepRan('count projects').assertStepRanTimes('count projects', 0).assertStepNotRan('send tips')
        assert.deepEqual(world.sent, [])
        await assert.rejects(app.runWorkflow(Plain, undefined, { steps: { one: new Map() } }), StepResultError)
        await app.app.close()
    })

    test('a claimed token takes a resume before the run waits for it; one the run does not own fails', async () => {
        reset()
        const app = await boot([Onboard])
        app.freezeTime()
        const early = await app.runWorkflow(Onboard, { userId: 10 }, { claim: [answered(10)] })
        await early.resume(answered(10), { score: 4 })
        early.assertSleeping()
        app.travel('3 days')
        await early.advance()
        early.assertCompleted({ answered: true, score: 4 })

        const late = await app.runWorkflow(Onboard, { userId: 11 })
        await assert.rejects(late.resume(answered(11), { score: 1 }), (error: Error) => {
            assert.equal(error.name, 'AssertionError')
            assert.match(error.message, /does not own the token "testing\.survey-answered\.11".*claim: \[token\]/)
            return true
        })
        await app.app.close()
    })

    test('a step that fails is retried after its backoff, then fails the run', async () => {
        reset()
        const app = await boot([Flaky])
        app.freezeTime()
        const run = await app.runWorkflow(Flaky)
        run.assertRetrying('call the CRM').assertStepRanTimes('call the CRM', 1)
        await run.advance()
        run.assertRetrying('call the CRM')
        app.travel('10 seconds')
        await run.advance()
        run.assertFailed('The step "call the CRM" failed 2 times')
            .assertFailed(/CRM is busy/)
            .assertStepRanTimes('call the CRM', 2)
        assert.equal(world.failures, 2)
        await app.app.close()
    })

    test('a failing assertion shows the run and its steps', async () => {
        reset()
        const app = await boot([Onboard, Plain])
        app.freezeTime()
        const run = await app.runWorkflow(Onboard, { userId: 12 })
        assert.throws(
            () => run.assertCompleted(),
            (error: Error) => {
                assert.equal(error.name, 'AssertionError')
                assert.match(error.message, /^Expected the run to complete\.\nThe run \w+ of "testing\.onboard" is waiting\./)
                assert.match(error.message, /\n {2}step "send welcome email" completed after 1 try\n {2}sleep "1" pending$/)
                return true
            },
        )
        assert.throws(() => run.assertWaitingFor(answered(12)), /Expected the run to wait for the token "testing\.survey-answered\.12"/)
        assert.throws(() => run.assertStepRanTimes('send welcome email', 2), /to run 2 times, but it ran once/)
        const plain = await app.runWorkflow(Plain)
        plain.assertCompleted(1)
        assert.throws(() => plain.assertCompleted(2), /Expected the run to return 2, but it returned 1\./)
        assert.throws(() => plain.assertFailed(), /Expected the run to fail\./)
        await app.app.close()
    })
})

describe('workflow.fake()', () => {
    test('records starts with their input instead of running them', async () => {
        reset()
        const app = await boot([Onboard, Plain])
        const started = await app.app.scope(async () => {
            const fake = workflow.fake()
            const first = await Onboard.start({ userId: 1 })
            await Onboard.start({ userId: 2 }, { delay: '1 hour', attributes: { plan: 'pro' }, claim: [answered(2)] })
            assert.equal(await workflow.find(first.id), null, 'a faked start saves nothing')
            return fake
        })
        started.assertStarted(Onboard)
        started.assertStarted(Onboard, (input) => input.userId === 2)
        started.assertStartedTimes(Onboard, 2)
        started.assertNotStarted(Onboard, (input) => input.userId === 3)
        started.assertNotStarted(Plain)
        assert.deepEqual(
            started.started(Onboard).map((run) => [run.input, run.delay, run.attributes, run.claim]),
            [
                [{ userId: 1 }, 0, {}, []],
                [{ userId: 2 }, 3_600_000, { plan: 'pro' }, ['testing.survey-answered.2']],
            ],
        )
        assert.deepEqual(world.sent, [], 'nothing ran')
        assert.throws(() => started.assertStarted(Onboard, (input) => input.userId === 5), {
            message: 'The workflow "testing.onboard" was started 2 times, but no input passed the check. Started: "testing.onboard" ×2.',
        })
        assert.throws(() => started.assertNothingStarted(), {
            message: 'Expected no workflow to be started. Started: "testing.onboard" ×2.',
        })
        assert.throws(() => started.assertStartedTimes(Plain, 1), /started once, but it was started no times/)
        await app.app.close()
    })

    test('with a list, catches only those workflows', async () => {
        reset()
        const app = await boot([Onboard, Plain])
        await app.app.scope(async () => {
            const started = workflow.fake([Onboard])
            await Onboard.start({ userId: 1 })
            const { id } = await Plain.start()
            assert.equal((await workflow.find(id))?.status, 'completed', 'the sync queue ran the workflow the fake does not catch')
            started.assertStartedTimes(Onboard, 1)
            started.assertNotStarted(Plain)
        })
        await app.app.close()
    })
})
