// The scheduler: the application's tasks, what is due at an instant, and running them. Each task runs in its own scope
// (kind `schedule`) with its hooks; `withoutOverlapping()` and `onOneServer()` take cache locks. `schedule:run` calls
// runMinute() once a minute; tasks that repeat within the minute run from it until the minute ends.
import { spawn } from 'node:child_process'
import diagnostics from 'node:diagnostics_channel'
import { setImmediate, setTimeout as wait } from 'node:timers/promises'
import type { Cache, Lock } from '../cache/index.ts'
import type { ConsoleKernel } from '../console/index.ts'
import { MimarError } from '../errors/index.ts'
import { logFields } from '../log/index.ts'
import type { AnyJob } from '../queue/index.ts'
import { openScope, type ScopeApplication } from '../scope/index.ts'
import { TestClock } from '../time/index.ts'
import { collectTasks, type ScheduleDefinition } from './schedule.ts'
import { sealTask, type TaskAction, type TaskState } from './task.ts'

/** A task failed: a command or a program exited with another code than 0. */
export class TaskFailedError extends MimarError {
    constructor(message: string) {
        super('E_TASK_FAILED', message)
    }
}

/** A scheduled task, as `schedule:list` shows it. */
export interface ScheduledTaskInfo {
    readonly name: string
    readonly kind: TaskAction['kind']
    /** Its cron expression, five fields. */
    readonly expression: string
    /** Seconds between runs for a task that repeats within the minute, otherwise null. */
    readonly repeatSeconds: number | null
    readonly timeZone: string
    readonly withoutOverlapping: boolean
    readonly onOneServer: boolean
    /** Where the schedule that added it came from. */
    readonly source: string
}

/** What came of a task that was due. */
/** What the `mimar:schedule.task` channel publishes for each due task the scheduler runs or skips. */
export interface ScheduleTaskEvent {
    readonly task: string
    /** How the run ended, set before the trace ends: ran, skipped or failed. */
    outcome?: TaskOutcome['status']
    /** What the task failed with, when it did. */
    failure?: unknown
}

/** Traces every scheduled task run: subscribe with `diagnostics.tracingChannel('mimar:schedule.task')`. */
export const scheduleTaskChannel = diagnostics.tracingChannel<ScheduleTaskEvent>('mimar:schedule.task')

export interface TaskOutcome {
    readonly name: string
    readonly status: 'ran' | 'failed' | 'skipped'
    /** Why it was skipped, or its error's message; null when it ran. */
    readonly reason: string | null
    readonly error?: unknown
    readonly milliseconds: number
}

export interface SchedulerOptions {
    readonly app: ScopeApplication
    /** Runs command tasks. */
    readonly console: () => ConsoleKernel
    /** The cache the locks are taken in. */
    readonly cache: () => Cache
    /** Where programs run by exec() start. */
    readonly basePath: string
    /** Whether the application registered the job, for the startup check. */
    readonly jobRegistered: (job: AnyJob) => boolean
}

export interface ScheduleRunOptions {
    /** Stops a minute's repeating tasks, and the loop of work(). Running tasks are waited for. */
    readonly signal?: AbortSignal
    /** Gets a line for each task that ran, failed or was skipped. */
    readonly log?: (line: string) => void
}

function minuteOf(instant: Temporal.Instant): Temporal.Instant {
    return instant.round({ smallestUnit: 'minute', roundingMode: 'floor' })
}

function message(error: unknown): string {
    return error instanceof Error ? error.message : String(error)
}

/** The last output of a command or a program, for its failure's message. */
class OutputTail {
    #text = ''
    readonly #echo: ((text: string) => void) | undefined

    constructor(echo?: (text: string) => void) {
        this.#echo = echo
    }

    readonly write = (chunk: string | Buffer): void => {
        const text = String(chunk)
        this.#echo?.(text)
        this.#text = (this.#text + text).slice(-2000)
    }

    get suffix(): string {
        const text = this.#text.trimEnd()
        return text === '' ? '' : ` Its last output:\n${text}`
    }
}

export class Scheduler {
    readonly #options: SchedulerOptions
    #tasks: TaskState[] = []
    /** Repeating tasks running in this process, which skip their turn until they finish. */
    readonly #running = new Set<TaskState>()

    constructor(options: SchedulerOptions) {
        this.#options = options
    }

    /** Runs the schedules' callbacks and checks their tasks; gives the problems found. Called once, at boot. */
    load(definitions: readonly { readonly value: ScheduleDefinition; readonly source: string }[]): { code: string; problem: string }[] {
        const problems: { code: string; problem: string }[] = []
        const named = new Map<string, TaskState>()
        const tasks: TaskState[] = []
        for (const { value, source } of definitions) {
            let states: TaskState[]
            try {
                states = collectTasks(value, source)
            } catch (error) {
                problems.push({ code: 'E_INVALID_SCHEDULE', problem: `${source}: ${message(error)}` })
                continue
            }
            for (const state of states) {
                try {
                    sealTask(state)
                } catch (error) {
                    problems.push({ code: 'E_INVALID_SCHEDULE', problem: `${source}: the task "${state.name}": ${message(error)}` })
                    continue
                }
                const { action } = state
                // By name, as it runs: a command the application registers under a package's command's name replaces it here too.
                if (action.kind === 'command' && this.#options.console().get(action.command.name) === undefined) {
                    problems.push({
                        code: 'E_UNREGISTERED_COMMAND',
                        problem: `${source} schedules the command "${action.command.name}", which is not registered. Export it from a file of app/console/commands/, or add it with app.add() in a provider.`,
                    })
                    continue
                }
                if (action.kind === 'job' && !this.#options.jobRegistered(action.job)) {
                    problems.push({
                        code: 'E_UNREGISTERED_JOB',
                        problem: `${source} schedules the job "${action.job.name}", which is not registered. Export it from a file of app/jobs/, or add it with app.add() in a provider.`,
                    })
                    continue
                }
                const earlier = named.get(state.name)
                if (earlier !== undefined) {
                    problems.push({
                        code: 'E_DUPLICATE_TASK',
                        problem: `Two scheduled tasks are named "${state.name}":\n  ${earlier.source}\n  ${state.source}\nName one of them with .name('…'): the name keys its locks and picks it in schedule:test.`,
                    })
                    continue
                }
                named.set(state.name, state)
                tasks.push(state)
            }
        }
        this.#tasks = tasks
        return problems
    }

    #zone(state: TaskState): string {
        return state.timeZone ?? this.#options.app.timeZone
    }

    #info(state: TaskState): ScheduledTaskInfo {
        return {
            name: state.name,
            kind: state.action.kind,
            expression: state.fields.join(' '),
            repeatSeconds: state.repeatSeconds,
            timeZone: this.#zone(state),
            withoutOverlapping: state.overlap !== null,
            onOneServer: state.oneServer,
            source: state.source,
        }
    }

    /** The tasks, in the order the schedule added them. */
    tasks(): readonly ScheduledTaskInfo[] {
        return this.#tasks.map((state) => this.#info(state))
    }

    /** When the task named `name` is next due after `after` (default now), in its time zone; null if never within five years. */
    next(name: string, after: Temporal.Instant = this.#options.app.clock.now()): Temporal.ZonedDateTime | null {
        const state = this.#tasks.find((task) => task.name === name)
        if (state === undefined) return null
        return state.cron!.next(after, this.#zone(state))
    }

    /** The tasks due at `at`: those whose expression names its minute, and those repeating within it whose second it is. */
    due(at: Temporal.Instant): readonly ScheduledTaskInfo[] {
        return this.#due(at).map((state) => this.#info(state))
    }

    #due(at: Temporal.Instant): TaskState[] {
        const second = Number(at.round({ smallestUnit: 'second', roundingMode: 'floor' }).epochMilliseconds / 1000) % 60
        return this.#tasks.filter(
            (state) => state.cron!.isDue(at, this.#zone(state)) && (state.repeatSeconds === null || second % state.repeatSeconds === 0),
        )
    }

    /** Runs the tasks due at `at`, together, and waits for them. Repeating tasks run once, if `at` is their second. */
    async runDue(at: Temporal.Instant, options: ScheduleRunOptions = {}): Promise<TaskOutcome[]> {
        const slot = at.round({ smallestUnit: 'second', roundingMode: 'floor' })
        return Promise.all(this.#due(at).map((state) => this.#start(state, state.repeatSeconds === null ? minuteOf(at) : slot, options)))
    }

    /**
     * Runs the minute that `minute` falls in: its tasks start together, and tasks that repeat within it run at their
     * seconds until it ends (or `signal` stops them). Waits for every run to finish.
     */
    async runMinute(minute: Temporal.Instant, options: ScheduleRunOptions = {}): Promise<TaskOutcome[]> {
        const start = minuteOf(minute)
        const due = this.#tasks.filter((state) => state.cron!.isDue(start, this.#zone(state)))
        const runs = due.map((state) => this.#start(state, start, options))
        const repeating = due.filter((state) => state.repeatSeconds !== null)
        for (let second = 1; second < 60 && repeating.length > 0; second++) {
            const now = repeating.filter((state) => second % state.repeatSeconds! === 0)
            if (now.length === 0) continue
            const slot = start.add({ seconds: second })
            if (!(await this.#waitUntil(slot, options.signal))) break
            for (const state of now) runs.push(this.#start(state, slot, options))
        }
        return Promise.all(runs)
    }

    /**
     * Runs each minute as it starts, until `signal` stops it, then waits for the runs still going. A minute runs once,
     * even when the clock is set back a little within it.
     */
    async work(options: ScheduleRunOptions = {}): Promise<void> {
        const running = new Set<Promise<unknown>>()
        let last: Temporal.Instant | null = null
        while (options.signal?.aborted !== true) {
            let next = minuteOf(this.#options.app.clock.now()).add({ minutes: 1 })
            if (last !== null && next.equals(last)) next = next.add({ minutes: 1 })
            if (!(await this.#waitUntil(next, options.signal))) break
            last = next
            const run: Promise<unknown> = this.runMinute(next, options).finally(() => running.delete(run))
            running.add(run)
        }
        await Promise.all(running)
    }

    /**
     * Runs the task named `name` now, whatever its frequency and constraints, with its hooks; `withoutOverlapping()`
     * still holds. Null when there is no such task. `output` gets a command's or a program's output as it comes.
     */
    async test(name: string, options: { output?: (text: string) => void } = {}): Promise<TaskOutcome | null> {
        const state = this.#tasks.find((task) => task.name === name)
        if (state === undefined) return null
        return this.#execute(state, this.#options.app.clock.now(), { force: true, output: options.output })
    }

    /**
     * Waits until the clock reads `instant`; false if `signal` stopped the wait. A timer can fire a millisecond or two
     * before the clock gets there, so the clock is read again after each one. A frozen test clock is moved there instead.
     */
    async #waitUntil(instant: Temporal.Instant, signal: AbortSignal | undefined): Promise<boolean> {
        const clock = this.#options.app.clock
        const left = () => Math.ceil(Number(instant.epochNanoseconds - clock.now().epochNanoseconds) / 1_000_000)
        if (clock instanceof TestClock && clock.frozen) {
            // Lets the runs started so far go on before time moves, as they would while waiting.
            await setImmediate()
            if (left() > 0) clock.travelTo(instant)
            return signal?.aborted !== true
        }
        for (let milliseconds = left(); milliseconds > 0; milliseconds = left()) {
            try {
                await wait(milliseconds, undefined, signal === undefined ? undefined : { signal })
            } catch {
                return false
            }
        }
        return signal?.aborted !== true
    }

    async #start(state: TaskState, slot: Temporal.Instant, options: ScheduleRunOptions): Promise<TaskOutcome> {
        let outcome: TaskOutcome
        if (state.repeatSeconds !== null && this.#running.has(state)) {
            outcome = { name: state.name, status: 'skipped', reason: 'its last run has not finished', milliseconds: 0 }
        } else {
            if (state.repeatSeconds !== null) this.#running.add(state)
            try {
                outcome = await this.#execute(state, slot, { force: false, signal: options.signal })
            } finally {
                this.#running.delete(state)
            }
        }
        if (options.log !== undefined) {
            const took = `${outcome.milliseconds} ms`
            if (outcome.status === 'ran') options.log(`Ran ${state.name} (${took})`)
            else if (outcome.status === 'failed') options.log(`${state.name} failed (${took}): ${outcome.reason}`)
            else options.log(`Skipped ${state.name}: ${outcome.reason}`)
        }
        return outcome
    }

    /** Why a due task should not run now, or null. */
    async #skipReason(state: TaskState, slot: Temporal.Instant): Promise<string | null> {
        const { app } = this.#options
        if (state.environments !== null && !state.environments.includes(app.environment)) {
            return `it runs only in ${state.environments.join(', ')}, and this is ${app.environment}`
        }
        if (state.windows.length > 0) {
            const local = slot.toZonedDateTimeISO(this.#zone(state))
            const time = local.hour * 60 + local.minute
            for (const window of state.windows) {
                const within =
                    window.from <= window.to ? time >= window.from && time <= window.to : time >= window.from || time <= window.to
                if (within !== window.inside)
                    return window.inside ? 'it is outside its between() hours' : 'it is inside its unlessBetween() hours'
            }
        }
        for (const { run, check } of state.checks) {
            const value = typeof check === 'boolean' ? check : await check()
            if (Boolean(value) !== run) return run ? 'its when() check gave false' : 'its skip() check gave true'
        }
        return null
    }

    async #execute(
        state: TaskState,
        slot: Temporal.Instant,
        options: { force: boolean; signal?: AbortSignal | undefined; output?: ((text: string) => void) | undefined },
    ): Promise<TaskOutcome> {
        const { app } = this.#options
        const began = performance.now()
        const event: ScheduleTaskEvent = { task: state.name }
        const outcome = (status: TaskOutcome['status'], reason: string | null, error?: unknown): TaskOutcome => {
            event.outcome = status
            if (status === 'failed') event.failure = error
            return {
                name: state.name,
                status,
                reason,
                ...(status === 'failed' ? { error } : {}),
                milliseconds: Math.round(performance.now() - began),
            }
        }
        const handle = openScope(app, 'schedule', {
            ...(options.signal === undefined ? {} : { signal: options.signal }),
            slots: [logFields.entry({ schedule: { task: state.name } })],
        })
        const hook = async (kind: string, run: () => unknown) => {
            try {
                await run()
            } catch (error) {
                app.report(error, { schedule: state.name, during: `the ${kind} hook of the scheduled task "${state.name}"` })
            }
        }
        // The trace starts inside the task's scope, where the tracer of its application is found.
        const traced = (work: () => Promise<TaskOutcome>) => () =>
            scheduleTaskChannel.hasSubscribers ? scheduleTaskChannel.tracePromise(work, event) : work()
        try {
            return await handle.run(
                traced(async () => {
                    let failure: { error: unknown } | null = null
                    let overlap: Lock | null = null
                    try {
                        if (!options.force) {
                            const reason = await this.#skipReason(state, slot)
                            if (reason !== null) return outcome('skipped', reason)
                            if (state.oneServer) {
                                const seconds = slot.epochMilliseconds / 1000
                                const lock = this.#options.cache().lock(`mimar:schedule:${state.name}:${seconds}`, '1 hour')
                                if (!(await lock.acquire())) return outcome('skipped', 'another server ran it')
                            }
                        }
                        if (state.overlap !== null) {
                            overlap = this.#options.cache().lock(`mimar:schedule:${state.name}:running`, `${state.overlap}ms`)
                            if (!(await overlap.acquire())) {
                                overlap = null
                                return outcome('skipped', 'its last run has not finished')
                            }
                        }
                        for (const url of state.pingBefore) await this.#ping(state, url)
                        for (const run of state.before) await run()
                        await this.#run(state, options.output)
                    } catch (error) {
                        failure = { error }
                    }
                    try {
                        if (failure === null) {
                            for (const run of state.success) await hook('onSuccess', run)
                        } else {
                            app.report(failure.error, { schedule: state.name })
                            for (const run of state.failure) await hook('onFailure', () => run(failure!.error))
                        }
                        for (const run of state.after) await hook('after', run)
                        for (const url of state.pingAfter) await this.#ping(state, url)
                    } finally {
                        await overlap?.release()
                    }
                    return failure === null ? outcome('ran', null) : outcome('failed', message(failure.error), failure.error)
                }),
            )
        } finally {
            await handle.finish()
        }
    }

    async #run(state: TaskState, echo: ((text: string) => void) | undefined): Promise<void> {
        const { action } = state
        switch (action.kind) {
            case 'call':
                await action.run()
                return
            case 'job':
                await action.job.dispatch(action.payload)
                return
            case 'command': {
                const output = new OutputTail(echo)
                const code = await this.#options.console().run([action.command.name, ...action.args], {
                    stdout: output.write,
                    stderr: output.write,
                    interactive: false,
                    colors: false,
                    environment: this.#options.app.environment,
                })
                if (code !== 0) throw new TaskFailedError(`The command "${state.name}" exited with code ${code}.${output.suffix}`)
                return
            }
            case 'exec': {
                const output = new OutputTail(echo)
                await new Promise<void>((resolve, reject) => {
                    const child = spawn(action.file, action.args, {
                        cwd: this.#options.basePath,
                        stdio: ['ignore', 'pipe', 'pipe'],
                        windowsHide: true,
                    })
                    child.stdout.on('data', output.write)
                    child.stderr.on('data', output.write)
                    child.once('error', (error: NodeJS.ErrnoException) => {
                        reject(
                            new TaskFailedError(
                                error.code === 'ENOENT'
                                    ? `The program "${action.file}" was not found. exec() runs no shell, so give a program on the PATH, or its path.`
                                    : `The program "${action.file}" could not start: ${error.message}`,
                            ),
                        )
                    })
                    child.once('close', (code, signal) => {
                        if (code === 0) resolve()
                        else {
                            const how = code === null ? `was stopped by ${signal}` : `exited with code ${code}`
                            reject(new TaskFailedError(`"${state.name}" ${how}.${output.suffix}`))
                        }
                    })
                })
                return
            }
        }
    }

    /** Sends a GET request for a monitoring service; a failure is reported, and the task goes on. */
    async #ping(state: TaskState, url: string): Promise<void> {
        try {
            const response = await fetch(url, { signal: AbortSignal.timeout(10_000) })
            await response.body?.cancel()
            if (!response.ok) throw new Error(`it answered ${response.status}`)
        } catch (error) {
            this.#options.app.report(
                new MimarError('E_SCHEDULE_PING', `The ping to ${url} for the scheduled task "${state.name}" failed: ${message(error)}`),
                { schedule: state.name },
            )
        }
    }
}
