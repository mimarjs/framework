// The scheduler on an application: the fixture's schedule (app/console/schedule.ts) found at boot, every frequency
// against a table of instants, time zones and daylight-saving changes, constraints, hooks and pings, command and
// program tasks, withoutOverlapping, onOneServer with two schedulers sharing a cache, tasks that repeat within the
// minute, the commands, and the startup checks.
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay, setImmediate } from 'node:timers/promises'
import { beforeEach, describe, test } from 'node:test'
import { Application, StartupError } from 'mimarjs'
import { createCacheTables } from 'mimarjs/cache'
import { defineCommand } from 'mimarjs/console'
import { defineJob } from 'mimarjs/queue'
import { defineSchedule, type ScheduledTask, Scheduler, type TaskOutcome } from 'mimarjs/schedule'
import { createTestApp, type TestApplication } from 'mimarjs/testing'
import { now } from 'mimarjs/time'
import { currentScope } from '../../src/scope/index.ts'
import { brokenReport } from '../fixtures/schedule-app/app/console/commands/reminders.ts'
import { seen } from '../fixtures/schedule-app/seen.ts'

const basePath = join(import.meta.dirname, '..', 'fixtures', 'schedule-app')
const sqlite = { LOG_CHANNEL: 'null', DB_CONNECTION: 'sqlite', DB_DATABASE: ':memory:', CACHE_STORE: 'memory' }
const instant = (text: string) => Temporal.Instant.from(text)
const mark = (name: string) => () => void seen.push(name)

async function make(definitions: unknown[] = [], env: Record<string, string> = {}): Promise<TestApplication> {
    return createTestApp(Application.configure({ basePath }).create(), {
        env: { ...sqlite, ...env },
        register: (app) => app.add(...definitions),
    })
}

async function within<T>(definitions: unknown[], body: (instance: TestApplication) => Promise<T>, env: Record<string, string> = {}) {
    const instance = await make(definitions, env)
    try {
        return await body(instance)
    } finally {
        await instance.app.close()
    }
}

function only(outcomes: readonly TaskOutcome[], name: string): TaskOutcome {
    const found = outcomes.find((outcome) => outcome.name === name)
    assert.ok(found !== undefined, `no outcome for ${name}`)
    return found
}

beforeEach(() => {
    seen.length = 0
})

describe('the schedule', () => {
    test('is found in app/console/schedule.ts and runs what is due, each task in its time zone', async () => {
        await within([], async (instance) => {
            // Monday 2026-12-07, 08:00 in Paris: the reminders (weekdays at 08:00, Paris), the sitemap (hourly) and
            // the heartbeat (every fifteen minutes).
            assert.deepEqual(await instance.app.runSchedule('2026-12-07T08:00:00+01:00'), [
                'reminders:send --force',
                'sitemap.build',
                'heartbeat',
            ])
            assert.deepEqual(seen.sort(), ['heartbeat', 'reminders --force', 'sitemap full=true'], 'they ran together')
            // The same time on Sunday, and 08:00 UTC on Monday, which is 09:00 in Paris.
            assert.deepEqual(await instance.app.runSchedule('2026-12-06T08:00:00+01:00'), ['sitemap.build', 'heartbeat'])
            assert.deepEqual(await instance.app.runSchedule('2026-12-07T08:00:00Z'), ['sitemap.build', 'heartbeat'])
            assert.deepEqual(await instance.app.runSchedule(instant('2026-12-07T08:07:00Z')), [])
            instance.freezeTime(instant('2026-12-07T09:45:10Z'))
            assert.deepEqual(await instance.runSchedule(), ['heartbeat'], 'now, by default, and from the test application')
            await assert.rejects(instance.app.runSchedule('Monday morning'), { code: 'E_INVALID_DATE' })
        })
    })

    test('runs each task in a scope of its own, of kind schedule', async () => {
        const schedule = defineSchedule((schedule) => {
            schedule.call('scoped', () => void seen.push(currentScope()?.kind ?? 'none'))
        })
        await within([schedule], async (instance) => {
            await instance.app.runSchedule('2026-12-07T10:07:00Z')
            assert.deepEqual(seen, ['schedule'])
        })
    })

    test('is fixed once the application has booted', async () => {
        let kept: ScheduledTask | undefined
        const schedule = defineSchedule((schedule) => {
            kept = schedule.call('kept', mark('kept'))
        })
        await within([schedule], async () => {
            assert.throws(() => kept!.daily(), {
                code: 'E_INVALID_SCHEDULE',
                message: /The task "kept" cannot change with \.daily\(\): the schedule is fixed once the application has booted\./,
            })
        })
    })
})

describe('frequencies', () => {
    // [name, frequency, expression, an instant it is due, an instant it is not] in UTC, the default APP_TIMEZONE.
    // 2026-12-06 is a Sunday.
    const table: [string, (task: ScheduledTask) => ScheduledTask, string, string, string | null][] = [
        ['everyMinute', (task) => task.everyMinute(), '* * * * *', '2026-12-07T10:01Z', null],
        ['everyTwoMinutes', (task) => task.everyTwoMinutes(), '*/2 * * * *', '2026-12-07T10:02Z', '2026-12-07T10:03Z'],
        ['everyFiveMinutes', (task) => task.everyFiveMinutes(), '*/5 * * * *', '2026-12-07T10:05Z', '2026-12-07T10:06Z'],
        ['everyTenMinutes', (task) => task.everyTenMinutes(), '*/10 * * * *', '2026-12-07T10:20Z', '2026-12-07T10:25Z'],
        ['everyFifteenMinutes', (task) => task.everyFifteenMinutes(), '*/15 * * * *', '2026-12-07T10:45Z', '2026-12-07T10:50Z'],
        ['everyThirtyMinutes', (task) => task.everyThirtyMinutes(), '*/30 * * * *', '2026-12-07T10:30Z', '2026-12-07T10:45Z'],
        ['hourly', (task) => task.hourly(), '0 * * * *', '2026-12-07T10:00Z', '2026-12-07T10:01Z'],
        [
            'hourly after everyFiveMinutes',
            (task) => task.everyFiveMinutes().hourly(),
            '0 * * * *',
            '2026-12-07T11:00Z',
            '2026-12-07T11:05Z',
        ],
        ['hourlyAt', (task) => task.hourlyAt(37), '37 * * * *', '2026-12-07T10:37Z', '2026-12-07T10:00Z'],
        ['daily', (task) => task.daily(), '0 0 * * *', '2026-12-07T00:00Z', '2026-12-07T01:00Z'],
        ['dailyAt', (task) => task.dailyAt('13:08'), '8 13 * * *', '2026-12-07T13:08Z', '2026-12-07T13:09Z'],
        ['twiceDaily', (task) => task.twiceDaily(3, 15), '0 3,15 * * *', '2026-12-07T15:00Z', '2026-12-07T14:00Z'],
        ['twiceDaily by default', (task) => task.twiceDaily(), '0 1,13 * * *', '2026-12-07T13:00Z', '2026-12-07T12:00Z'],
        ['weekly', (task) => task.weekly(), '0 0 * * 0', '2026-12-06T00:00Z', '2026-12-07T00:00Z'],
        ['weeklyOn', (task) => task.weeklyOn('monday', '8:00'), '0 8 * * 1', '2026-12-07T08:00Z', '2026-12-08T08:00Z'],
        ['monthly', (task) => task.monthly(), '0 0 1 * *', '2026-12-01T00:00Z', '2026-12-02T00:00Z'],
        ['monthlyOn', (task) => task.monthlyOn(4, '15:00'), '0 15 4 * *', '2026-12-04T15:00Z', '2026-12-05T15:00Z'],
        ['quarterly', (task) => task.quarterly(), '0 0 1 1-12/3 *', '2026-10-01T00:00Z', '2026-11-01T00:00Z'],
        ['yearly', (task) => task.yearly(), '0 0 1 1 *', '2027-01-01T00:00Z', '2026-12-01T00:00Z'],
        ['weekdays', (task) => task.weekdays(), '* * * * 1-5', '2026-12-07T10:01Z', '2026-12-06T10:01Z'],
        ['weekdays then daily', (task) => task.weekdays().daily(), '0 0 * * 1-5', '2026-12-07T00:00Z', '2026-12-06T00:00Z'],
        ['weekdays then hourly', (task) => task.weekdays().hourly(), '0 * * * 1-5', '2026-12-08T10:00Z', '2026-12-12T10:00Z'],
        ['weekends', (task) => task.weekends(), '* * * * 6,0', '2026-12-06T10:01Z', '2026-12-07T10:01Z'],
        ['days', (task) => task.days('tuesday', 4).daily(), '0 0 * * 2,4', '2026-12-10T00:00Z', '2026-12-09T00:00Z'],
        ['cron', (task) => task.cron('*/20 9-17 * * *'), '*/20 9-17 * * *', '2026-12-07T09:40Z', '2026-12-07T08:40Z'],
        ['cron with a nickname', (task) => task.cron('@weekly'), '0 0 * * 0', '2026-12-13T00:00Z', '2026-12-14T00:00Z'],
        ['everySecond', (task) => task.everySecond(), '* * * * *', '2026-12-07T10:00:07Z', null],
        ['everyTenSeconds', (task) => task.everyTenSeconds(), '* * * * *', '2026-12-07T10:00:20Z', '2026-12-07T10:00:25Z'],
        ['everyThirtySeconds', (task) => task.everyThirtySeconds(), '* * * * *', '2026-12-07T10:00:30Z', '2026-12-07T10:00:10Z'],
    ]

    test('each sets the fields of its expression, and is due at the instants it names', async () => {
        const schedule = defineSchedule((schedule) => {
            for (const [name, frequency] of table) frequency(schedule.call(name, () => {}))
        })
        await within([schedule], async (instance) => {
            const scheduler = instance.resolve(Scheduler)
            const expressions = new Map(scheduler.tasks().map((task) => [task.name, task.expression]))
            for (const [name, , expression, dueAt, notDueAt] of table) {
                assert.equal(expressions.get(name), expression, name)
                assert.ok(
                    scheduler.due(instant(dueAt)).some((task) => task.name === name),
                    `${name} is due at ${dueAt}`,
                )
                if (notDueAt !== null) {
                    assert.ok(!scheduler.due(instant(notDueAt)).some((task) => task.name === name), `${name} is not due at ${notDueAt}`)
                }
            }
        })
    })

    test('refuse what they cannot run', async () => {
        const problems = await startupProblems([
            defineSchedule((schedule) => {
                schedule.call('late', () => {}).dailyAt('25:00')
            }),
        ])
        assert.match(problems, /The task "late" was given the time "25:00"\. Write it as HH:MM, from 00:00 to 23:59 \(\.dailyAt\(\)\)\./)
        for (const [frequency, message] of [
            [(task: ScheduledTask) => task.hourlyAt(60), /was given the minute 60\. Use 0 to 59/],
            [(task: ScheduledTask) => task.twiceDaily(1, 24), /was given the hour 24\. Use 0 to 23/],
            [
                (task: ScheduledTask) => task.weeklyOn(7 as never),
                /was given the day 7\. Use 0 \(Sunday\) to 6 \(Saturday\), or a name such as 'monday'/,
            ],
            [(task: ScheduledTask) => task.monthlyOn(32), /was given the day 32\. Use 1 to 31/],
            [(task: ScheduledTask) => task.cron('* * *'), /The cron expression "\* \* \*" has 3 fields/],
            [
                (task: ScheduledTask) => task.timezone('Mars/Olympus'),
                /was given the time zone "Mars\/Olympus", which is not one\. Use an IANA name/,
            ],
            [
                (task: ScheduledTask) => task.thenPing('ftp://example.com'),
                /was given "ftp:\/\/example\.com", which is not an http or https URL/,
            ],
        ] as const) {
            assert.match(await startupProblems([defineSchedule((schedule) => void frequency(schedule.call('task', () => {})))]), message)
        }
    })
})

describe('time zones and daylight-saving changes', () => {
    const schedule = defineSchedule((schedule) => {
        schedule.call('at-02:30', mark('at-02:30')).dailyAt('02:30').timezone('Europe/Paris')
        schedule.call('at-half-past', mark('at-half-past')).hourlyAt(30).timezone('Europe/Paris')
    })

    // The fixture's own tasks (the heartbeat, the sitemap) left out.
    const ran = async (instance: TestApplication, at: string) =>
        (await instance.app.runSchedule(at)).filter((name) => name.startsWith('at-'))

    test('a task at a skipped time runs at the first minute after the gap, once', async () => {
        await within([schedule], async (instance) => {
            // 2026-03-29 in Paris: 02:00 becomes 03:00.
            assert.deepEqual(await ran(instance, '2026-03-29T01:30:00+01:00'), ['at-half-past'])
            assert.deepEqual(await ran(instance, '2026-03-29T03:00:00+02:00'), ['at-02:30'])
            assert.deepEqual(await ran(instance, '2026-03-29T03:30:00+02:00'), ['at-half-past'])
        })
    })

    test('a task at a repeated time runs once; a task every hour runs in both passes', async () => {
        await within([schedule], async (instance) => {
            // 2026-10-25 in Paris: 03:00 goes back to 02:00, so 02:30 comes twice.
            assert.deepEqual(await ran(instance, '2026-10-25T02:30:00+02:00'), ['at-02:30', 'at-half-past'])
            assert.deepEqual(await ran(instance, '2026-10-25T02:30:00+01:00'), ['at-half-past'])
        })
    })
})

describe('constraints', () => {
    test('environments, between, unlessBetween, when and skip', async () => {
        const schedule = defineSchedule((schedule) => {
            schedule.call('production-only', mark('production-only')).environments('production')
            schedule.call('office-hours', mark('office-hours')).between('09:00', '17:00')
            schedule.call('night', mark('night')).between('22:00', '06:00')
            schedule.call('not-at-lunch', mark('not-at-lunch')).unlessBetween('12:00', '13:00')
            schedule.call('when-false', mark('when-false')).when(false)
            schedule.call('when-async', mark('when-async')).when(async () => true)
            schedule.call('skipped', mark('skipped')).skip(() => true)
        })
        await within([schedule], async (instance) => {
            assert.deepEqual(await instance.app.runSchedule('2026-12-07T12:31:00Z'), ['office-hours', 'when-async'])
            assert.deepEqual(await instance.app.runSchedule('2026-12-07T23:01:00Z'), ['night', 'not-at-lunch', 'when-async'])
            const outcomes = await instance.resolve(Scheduler).runDue(instant('2026-12-07T12:31:00Z'))
            assert.equal(only(outcomes, 'production-only').reason, 'it runs only in production, and this is testing')
            assert.equal(only(outcomes, 'night').reason, 'it is outside its between() hours')
            assert.equal(only(outcomes, 'not-at-lunch').reason, 'it is inside its unlessBetween() hours')
            assert.equal(only(outcomes, 'when-false').reason, 'its when() check gave false')
            assert.equal(only(outcomes, 'skipped').reason, 'its skip() check gave true')
        })
    })
})

describe('hooks', () => {
    test('run around the task in order, with the pings, and see a failure', async () => {
        const server = createServer((request, response) => {
            seen.push(`ping ${request.url}`)
            response.end('ok')
        })
        await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
        const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
        const schedule = defineSchedule((schedule) => {
            schedule
                .call('works', mark('works'))
                .pingBefore(`${url}/start`)
                .before(mark('before'))
                .onSuccess(mark('success'))
                .onFailure(() => void seen.push('failure'))
                .after(mark('after'))
                .thenPing(`${url}/done`)
                .hourlyAt(10)
            schedule
                .call('breaks', () => {
                    throw new Error('the rates service is down')
                })
                .onSuccess(mark('success'))
                .onFailure((error) => void seen.push(`failure: ${(error as Error).message}`))
                .after(mark('after'))
                .hourlyAt(20)
            schedule
                .call('never-starts', mark('never-starts'))
                .before(() => {
                    throw new Error('no disk')
                })
                .onFailure((error) => void seen.push(`failure: ${(error as Error).message}`))
                .after(() => {
                    throw new Error('the after hook broke')
                })
                .hourlyAt(5)
        })
        try {
            await within([schedule], async (instance) => {
                const scheduler = instance.resolve(Scheduler)
                assert.equal(only(await scheduler.runDue(instant('2026-12-07T10:10:00Z')), 'works').status, 'ran')
                assert.deepEqual(seen, ['ping /start', 'before', 'works', 'success', 'after', 'ping /done'])
                seen.length = 0
                const broken = only(await scheduler.runDue(instant('2026-12-07T10:20:00Z')), 'breaks')
                assert.equal(broken.status, 'failed')
                assert.equal(broken.reason, 'the rates service is down')
                assert.deepEqual(seen, ['failure: the rates service is down', 'after'])
                seen.length = 0
                const never = only(await scheduler.runDue(instant('2026-12-07T10:05:00Z')), 'never-starts')
                assert.equal(never.status, 'failed', 'a before hook that throws fails the task')
                assert.deepEqual(seen, ['failure: no disk'], 'the task did not run; the after hook that broke was reported')
            })
        } finally {
            server.close()
        }
    })
})

describe('commands and programs', () => {
    test('a command runs through the console; a program without a shell; a failure keeps their last output', async () => {
        const schedule = defineSchedule((schedule) => {
            schedule.command(brokenReport).hourlyAt(7)
            schedule.exec(process.execPath, ['-e', 'console.log("dumped")']).name('dump').hourlyAt(7)
            schedule.exec(process.execPath, ['-e', 'console.error("disk full"); process.exit(2)']).name('dump-fails').hourlyAt(7)
            schedule.exec('mimar-no-such-program').name('missing').hourlyAt(7)
        })
        await within([schedule], async (instance) => {
            const outcomes = await instance.resolve(Scheduler).runDue(instant('2026-12-07T10:07:00Z'))
            assert.match(
                only(outcomes, 'reports:broken').reason!,
                /^The command "reports:broken" exited with code 3\. Its last output:\n.*The report server is down\.$/s,
            )
            assert.equal(only(outcomes, 'dump').status, 'ran')
            assert.match(only(outcomes, 'dump-fails').reason!, /^"dump-fails" exited with code 2\. Its last output:\ndisk full$/)
            assert.equal(
                only(outcomes, 'missing').reason,
                'The program "mimar-no-such-program" was not found. exec() runs no shell, so give a program on the PATH, or its path.',
            )
        })
    })
})

describe('withoutOverlapping', () => {
    test('skips a run while the last one is going, and runs once it has finished', async () => {
        let release: () => void = () => {}
        const gate = new Promise<void>((resolve) => {
            release = resolve
        })
        const schedule = defineSchedule((schedule) => {
            schedule
                .call('slow', async () => {
                    seen.push('slow')
                    await gate
                })
                .withoutOverlapping({ expiresAfter: '10 minutes' })
        })
        await within([schedule], async (instance) => {
            const scheduler = instance.resolve(Scheduler)
            const first = scheduler.runDue(instant('2026-12-07T10:01:00Z'))
            while (!seen.includes('slow')) await setImmediate()
            const second = only(await scheduler.runDue(instant('2026-12-07T10:02:00Z')), 'slow')
            assert.deepEqual([second.status, second.reason], ['skipped', 'its last run has not finished'])
            release()
            assert.equal(only(await first, 'slow').status, 'ran')
            assert.equal(only(await scheduler.runDue(instant('2026-12-07T10:03:00Z')), 'slow').status, 'ran')
            assert.deepEqual(seen, ['slow', 'slow'])
        })
    })
})

describe('onOneServer', () => {
    test('two schedulers sharing a cache run the task once each minute', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'mimar-schedule-'))
        const shared = { CACHE_STORE: 'database', DB_DATABASE: join(directory, 'shared.sqlite') }
        const schedule = defineSchedule((schedule) => {
            schedule.call('report', mark('report')).onOneServer()
        })
        const one = await make([schedule], shared)
        const two = await make([schedule], shared)
        try {
            await one.app.scope(() => createCacheTables())
            for (const minute of ['2026-12-07T10:01:00Z', '2026-12-07T10:02:00Z']) {
                const at = instant(minute)
                const [first, second] = await Promise.all([one.resolve(Scheduler).runDue(at), two.resolve(Scheduler).runDue(at)])
                const outcomes = [only(first, 'report'), only(second, 'report')]
                assert.deepEqual(outcomes.map((outcome) => outcome.status).sort(), ['ran', 'skipped'], minute)
                assert.equal(outcomes.find((outcome) => outcome.status === 'skipped')!.reason, 'another server ran it')
            }
            assert.deepEqual(seen, ['report', 'report'])
        } finally {
            await one.app.close()
            await two.app.close()
            await rm(directory, { recursive: true, force: true })
        }
    })
})

describe('commands', () => {
    test('schedule:run runs the minute, and tasks that repeat within it at their seconds', async () => {
        let seconds = 0
        const schedule = defineSchedule((schedule) => {
            schedule.call('every-ten-seconds', () => void seen.push(`at :${now().toZonedDateTimeISO('UTC').second}`)).everyTenSeconds()
            schedule.call('every-second', () => void seconds++).everySecond()
        })
        await within([schedule], async (instance) => {
            instance.freezeTime(instant('2026-12-07T10:07:00Z'))
            const result = await instance.command('schedule:run')
            assert.equal(result.exitCode, 0, result.errorOutput)
            assert.deepEqual(seen, ['at :0', 'at :10', 'at :20', 'at :30', 'at :40', 'at :50'])
            assert.equal(seconds, 60)
            assert.match(result.output, /^Ran every-ten-seconds \(\d+ ms\)$/m)
            assert.equal(instance.clock.now().toString(), '2026-12-07T10:07:59Z', 'it stayed for the minute')
        })
    })

    test('schedule:run says when nothing is due, and fails when a task failed', async () => {
        const schedule = defineSchedule((schedule) => {
            schedule.command(brokenReport).dailyAt('03:00')
        })
        await within([schedule], async (instance) => {
            instance.freezeTime(instant('2026-12-07T10:07:00Z'))
            assert.match((await instance.command('schedule:run')).output, /No scheduled tasks are due\./)
            instance.freezeTime(instant('2026-12-07T03:00:00Z'))
            const result = await instance.command('schedule:run')
            assert.equal(result.exitCode, 1)
            assert.match(result.output, /reports:broken failed \(\d+ ms\): The command "reports:broken" exited with code 3/)
        })
    })

    test('schedule:list shows each task with when it next runs', async () => {
        await within([], async (instance) => {
            instance.freezeTime(instant('2026-12-06T12:00:00Z'))
            const { output } = await instance.command('schedule:list')
            assert.match(output, /0 8 \* \* 1-5 \(Europe\/Paris\)\s+reminders:send --force\s+2026-12-07 08:00 \(in 19 hours\)/)
            assert.match(output, /0 \* \* \* \*\s+sitemap\.build\s+2026-12-06 13:00 \(in 1 hour\)/)
            assert.match(output, /\*\/15 \* \* \* \*\s+heartbeat\s+2026-12-06 12:15 \(in 15 minutes\)/)
        })
    })

    test('schedule:list warns when the locks are kept where other runs cannot see them', async () => {
        const schedule = defineSchedule((schedule) => {
            schedule.call('report', () => {}).onOneServer()
        })
        await within([schedule], async (instance) => {
            const { errorOutput, output } = await instance.command('schedule:list')
            assert.match(
                errorOutput + output,
                /CACHE_STORE is "memory", which each process keeps to itself, so onOneServer\(\) cannot see the locks other runs take\./,
            )
            assert.match(output, /report \(on one server\)/)
        })
    })

    test('schedule:test runs one task now, whatever its frequency', async () => {
        await within([], async (instance) => {
            instance.freezeTime(instant('2026-12-06T12:07:00Z'))
            const result = await instance.command('schedule:test', ['reminders:send --force'])
            assert.equal(result.exitCode, 0, result.errorOutput)
            assert.match(result.output, /Sent 3 reminders\./)
            assert.match(result.output, /Ran reminders:send --force \(\d+ ms\)\./)
            assert.deepEqual(seen, ['reminders --force'])
            const unknown = await instance.command('schedule:test', ['reminders'])
            assert.equal(unknown.exitCode, 1)
            assert.match(
                unknown.errorOutput,
                /There is no scheduled task named "reminders"\. The tasks: "reminders:send --force", "sitemap\.build" and "heartbeat"\./,
            )
            assert.match((await instance.command('schedule:test')).errorOutput, /Name the task to run: npx mimar schedule:test <name>\./)
        })
    })

    test('schedule:work runs each minute as it starts, until stopped', async () => {
        const stop = new AbortController()
        const schedule = defineSchedule((schedule) => {
            schedule.call('tick', () => {
                seen.push(`tick at ${now().toZonedDateTimeISO('UTC').toPlainTime().toString({ smallestUnit: 'minute' })}`)
                stop.abort()
            })
        })
        await within([schedule], async (instance) => {
            instance.travelTo(instant('2026-12-07T10:06:59.900Z'))
            let output = ''
            const code = await instance.app.console.run(['schedule:work'], {
                stdout: (text) => {
                    output += text
                },
                stderr: (text) => {
                    output += text
                },
                signal: stop.signal,
            })
            assert.equal(code, 0, output)
            assert.deepEqual(seen, ['tick at 10:07'])
            assert.match(output, /Running the schedule every minute \(Ctrl\+C to stop\)\./)
            assert.match(output, /^\d\d:\d\d:\d\d Ran tick \(\d+ ms\)$/m)
            assert.match(output, /The schedule stopped\./)
        })
    })

    test('schedule:work waits for the clock when its timer fires early, and runs the minute once', async () => {
        const stop = new AbortController()
        const schedule = defineSchedule((schedule) => {
            schedule.call('tick', () => {
                seen.push(`tick at ${now().toZonedDateTimeISO('UTC').toPlainTime().toString({ smallestUnit: 'minute' })}`)
            })
        })
        await within([schedule], async (instance) => {
            instance.travelTo(instant('2026-12-07T10:06:59.900Z'))
            let started!: () => void
            const waiting = new Promise<void>((resolve) => {
                started = resolve
            })
            const run = instance.app.console.run(['schedule:work'], {
                stdout: (text) => {
                    if (text.includes('every minute')) started()
                },
                stderr: () => {},
                signal: stop.signal,
            })
            // schedule:work now waits 100 ms for 10:07. Setting the clock back 20 ms makes its timer fire at 10:06:59.980
            // by the clock, as a timer that fires early does.
            await waiting
            await setImmediate()
            instance.travelTo(instance.app.clock.now().subtract({ milliseconds: 20 }))
            await delay(300)
            stop.abort()
            assert.equal(await run, 0)
            assert.deepEqual(seen, ['tick at 10:07'])
        })
    })
})

async function startupProblems(definitions: unknown[]): Promise<string> {
    try {
        const instance = await make(definitions)
        await instance.app.close()
        return ''
    } catch (error) {
        assert.ok(error instanceof StartupError, String(error))
        return error.message
    }
}

describe('startup', () => {
    test('refuses a command or a job that is not registered, two tasks of one name, and an async callback', async () => {
        const stray = defineCommand({ name: 'stray', description: 'Not registered.', run() {} })
        const StrayJob = defineJob({ name: 'stray.job', handle() {} })
        const message = await startupProblems([
            defineSchedule((schedule) => {
                schedule.command(stray)
                schedule.job(StrayJob)
                schedule.call('heartbeat', () => {})
            }),
        ])
        assert.match(
            message,
            /app\.add\(\) schedules the command "stray", which is not registered\. Export it from a file of app\/console\/commands\/, or add it with app\.add\(\) in a provider\./,
        )
        assert.match(message, /app\.add\(\) schedules the job "stray\.job", which is not registered\. Export it from a file of app\/jobs\//)
        assert.match(
            message,
            /Two scheduled tasks are named "heartbeat":\n\s+app\.add\(\)\n\s+app\/console\/schedule\.ts schedule\n\s*Name one of them with \.name\('…'\)/,
        )
        assert.match(
            await startupProblems([defineSchedule((async () => {}) as never)]),
            /The schedule callback returned a promise\. It runs at boot and must add its tasks synchronously\./,
        )
        assert.match(
            await startupProblems([defineSchedule((schedule) => void schedule.command('reminders:send' as never))]),
            /schedule\.command\(\) takes a command made by defineCommand/,
        )
    })
})
