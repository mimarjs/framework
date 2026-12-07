// The workflow commands: workflow:list and workflow:show read runs; workflow:retry and workflow:cancel change them;
// workflow:recover queues the runs that should have moved on and have not; workflow:prune deletes old ones.
// `workflowRecover` and `workflowPrune` are exported so a schedule can run them:
// `schedule.command(workflowRecover).everyFiveMinutes()`.
import { arg, defineCommand, flag } from '../console/index.ts'
import { currentApplication } from '../scope/index.ts'
import { now } from '../time/index.ts'
import { WorkflowManager } from './manager.ts'
import { endedStatuses, type RunAttributes, type RunFilter, type RunStatus } from './store.ts'

const statuses = ['pending', 'running', 'waiting', 'completed', 'failed', 'cancelled'] as const

function manager(command: string): WorkflowManager {
    return currentApplication(command).resolve(WorkflowManager)
}

function ids(list: string | undefined): string[] {
    return (list ?? '')
        .split(',')
        .map((id) => id.trim())
        .filter((id) => id !== '')
}

function missing(id: string): string {
    return `No workflow run has the id ${id}. Run "npx mimar workflow:list" to list them.`
}

function time(instant: Temporal.Instant | null): string {
    return instant === null ? '' : instant.toString({ smallestUnit: 'second' })
}

function firstLine(text: string | null): string {
    const line = (text ?? '').split('\n')[0] ?? ''
    return line.length > 100 ? `${line.slice(0, 99)}…` : line
}

/** The flags that select runs, for workflow:list and workflow:cancel. */
const selectFlags = () => ({
    status: flag.enum(statuses, 'Only runs with this status.').optional(),
    name: flag.string('Only runs of the workflow with this name, as defineWorkflow() gave it: --name=users.onboard.').optional(),
    attribute: flag
        .string(
            'Only runs with these attributes, as name=value pairs separated by commas: --attribute=tenant=acme. A number, true or false matches that value; "quoted" text matches text.',
        )
        .optional(),
    limit: flag.number('Select at most this many runs.').default(50),
})

/** The attributes of `--attribute`: a value that reads as JSON (a number, true, false, "text") is that value, others are text. */
function attributes(text: string | undefined): RunAttributes | string {
    const selected: Record<string, string | number | boolean> = {}
    for (const pair of ids(text)) {
        const at = pair.indexOf('=')
        if (at < 1)
            return `--attribute takes name=value pairs, separated by commas: --attribute=tenant=acme,plan=pro. "${pair}" has no name.`
        const raw = pair.slice(at + 1)
        let value: string | number | boolean = raw
        try {
            const parsed: unknown = JSON.parse(raw)
            if (typeof parsed === 'string' || typeof parsed === 'number' || typeof parsed === 'boolean') value = parsed
        } catch {
            // Not JSON: the text itself.
        }
        selected[pair.slice(0, at)] = value
    }
    return selected
}

/** The filter the flags give, or the problem with them. */
function selection(flags: {
    status?: RunStatus | undefined
    name?: string | undefined
    attribute?: string | undefined
    limit: number
}): RunFilter | string {
    if (!Number.isInteger(flags.limit) || flags.limit < 1) return `--limit takes a whole number of at least 1, not ${flags.limit}.`
    const selected = attributes(flags.attribute)
    if (typeof selected === 'string') return selected
    return {
        ...(flags.status === undefined ? {} : { status: flags.status }),
        ...(flags.name === undefined ? {} : { name: flags.name }),
        ...(Object.keys(selected).length === 0 ? {} : { attributes: selected }),
        limit: flags.limit,
    }
}

const list = defineCommand({
    name: 'workflow:list',
    description: 'List workflow runs, newest first.',
    flags: { ...selectFlags(), json: flag.boolean('Write JSON, for tools and agents.') },
    async run({ flags, io }) {
        const filter = selection(flags)
        if (typeof filter === 'string') {
            io.error(filter)
            return 1
        }
        const runs = await manager('workflow:list').list(filter)
        if (flags.json) {
            io.json(runs)
            return 0
        }
        if (runs.length === 0) {
            io.info('No workflow runs found.')
            return 0
        }
        io.table(
            ['ID', 'Workflow', 'Status', 'Started at', 'Wakes at'],
            runs.map((run) => [run.id, run.name, run.status, time(run.startedAt), time(run.wakeAt)]),
        )
        return 0
    },
})

function took(started: Temporal.Instant, finished: Temporal.Instant | null): string {
    if (finished === null) return ''
    const elapsed = finished.epochMilliseconds - started.epochMilliseconds
    return elapsed < 1000 ? `${elapsed} ms` : `${(elapsed / 1000).toFixed(elapsed < 10_000 ? 1 : 0)} s`
}

const show = defineCommand({
    name: 'workflow:show',
    description: 'Show a workflow run: its input, status, attributes, output or error, and its steps.',
    args: { id: arg.string("The run's id.") },
    flags: { json: flag.boolean('Write JSON, for tools and agents.') },
    async run({ args, flags, io }) {
        const run = await manager('workflow:show').find(args.id)
        if (run === null) {
            io.error(missing(args.id))
            return 1
        }
        if (flags.json) {
            io.json(run)
            return 0
        }
        const ended = endedStatuses.includes(run.status)
        const rows: [string, string][] = [
            ['Run', run.id],
            ['Workflow', run.name],
            ['Status', run.attempt > 1 ? `${run.status} (attempt ${run.attempt})` : run.status],
            ['Input', JSON.stringify(run.input) ?? ''],
            ...Object.entries(run.attributes).map(([name, value]): [string, string] => ['Attribute', `${name}=${JSON.stringify(value)}`]),
            ['Started', time(run.startedAt)],
        ]
        if (run.finishedAt !== null) rows.push(['Finished', time(run.finishedAt)])
        if (!ended && run.wakeAt !== null) rows.push(['Wakes', time(run.wakeAt)])
        if (run.waitingFor.length > 0) rows.push(['Waits for', run.waitingFor.join(', ')])
        if (run.status === 'completed') rows.push(['Output', JSON.stringify(run.output) ?? ''])
        if (run.error !== null) rows.push([run.status === 'cancelled' ? 'Reason' : 'Error', run.error])
        for (const [label, value] of rows) io.line(`${label.padEnd(10)}${value}`)
        if (run.steps.length === 0) return 0
        io.line('')
        io.table(
            ['Kind', 'Name', 'Status', 'Tries', 'Took', 'Error'],
            run.steps.map((step) => [
                step.kind,
                step.name,
                step.status,
                step.kind === 'step' ? step.tries : '',
                took(step.startedAt, step.finishedAt),
                firstLine(step.error),
            ]),
        )
        return 0
    },
})

const retry = defineCommand({
    name: 'workflow:retry',
    description: 'Make failed workflow runs go on from the step that failed, keeping the steps they passed.',
    args: { ids: arg.string('The ids of the failed runs, separated by commas.') },
    async run({ args, io }) {
        const workflows = manager('workflow:retry')
        let failing = false
        for (const id of ids(args.ids)) {
            if (await workflows.retry(id)) {
                io.success(`Retried the run ${id}: it goes on from the step that failed.`)
                continue
            }
            failing = true
            const run = await workflows.find(id)
            io.error(run === null ? missing(id) : `The run ${id} has not failed: it is ${run.status}.`)
        }
        return failing ? 1 : 0
    },
})

const cancel = defineCommand({
    name: 'workflow:cancel',
    description: 'Cancel unfinished workflow runs: by id, or the ones the flags select.',
    args: { ids: arg.string('The ids of the runs, separated by commas. Without them, the flags select the runs.').optional() },
    flags: {
        ...selectFlags(),
        reason: flag.string('Why the runs are cancelled, which workflow:show and the RunCancelled event give.').optional(),
        force: flag.boolean('Cancel the runs the flags select without asking.'),
    },
    async run({ args, flags, io }) {
        const workflows = manager('workflow:cancel')
        const filter = selection(flags)
        if (typeof filter === 'string') {
            io.error(filter)
            return 1
        }
        const filtered = filter.status !== undefined || filter.name !== undefined || filter.attributes !== undefined
        let selected = ids(args.ids)
        if (selected.length > 0 && filtered) {
            io.error('Give the ids of the runs to cancel, or select them with --status, --name or --attribute: not both.')
            return 1
        }
        if (selected.length === 0) {
            if (!filtered) {
                io.error('Give the ids of the runs to cancel, or select them with --status, --name or --attribute.')
                return 1
            }
            if (filter.status !== undefined && endedStatuses.includes(filter.status)) {
                io.error(
                    `A run that has completed, failed or been cancelled cannot be cancelled; --status=${filter.status} selects only those.`,
                )
                return 1
            }
            selected = (await workflows.list(filter)).filter((run) => !endedStatuses.includes(run.status)).map((run) => run.id)
            if (selected.length === 0) {
                io.info('No unfinished workflow runs found.')
                return 0
            }
            const question = selected.length === 1 ? 'Cancel 1 workflow run?' : `Cancel ${selected.length} workflow runs?`
            if (!flags.force && !(await io.confirm(question, { default: false }))) {
                io.info('Nothing was cancelled.')
                return 1
            }
        }
        let failing = false
        for (const id of selected) {
            if (await workflows.cancel(id, flags.reason === undefined ? {} : { reason: flags.reason })) {
                io.success(`Cancelled the run ${id}.`)
                continue
            }
            failing = true
            const run = await workflows.find(id)
            io.error(run === null ? missing(id) : `The run ${id} has already ended: it is ${run.status}.`)
        }
        return failing ? 1 : 0
    },
})

/** workflow:recover: schedule it every five minutes, `schedule.command(workflowRecover).everyFiveMinutes()`. */
export const workflowRecover = defineCommand({
    name: 'workflow:recover',
    description:
        'Queue an advance of each workflow run that should have moved on and has not: its wake time passed, or its worker stopped.',
    async run({ io }) {
        const woken = await manager('workflow:recover').recover()
        if (woken.length === 0) io.info('No overdue workflow runs found.')
        else io.success(woken.length === 1 ? `Queued the overdue run ${woken[0]}.` : `Queued ${woken.length} overdue runs.`)
    },
})

/** workflow:prune: schedule it daily, `schedule.command(workflowPrune).daily()`. */
export const workflowPrune = defineCommand({
    name: 'workflow:prune',
    description: 'Delete the workflow runs that ended more than --hours ago, with their steps and values.',
    flags: { hours: flag.number('How long ago a run must have ended to go, in hours.').default(24) },
    async run({ flags, io }) {
        if (!(flags.hours >= 0)) {
            io.error(`--hours takes a number of hours of at least 0, not ${flags.hours}.`)
            return 1
        }
        const removed = await manager('workflow:prune').prune(now().subtract({ milliseconds: Math.round(flags.hours * 3_600_000) }))
        io.success(`Deleted ${removed} workflow ${removed === 1 ? 'run' : 'runs'} that ended more than ${flags.hours} hours ago.`)
        return 0
    },
})

/** The workflow commands, which the application registers. */
export const workflowCommands = Object.freeze([list, show, retry, cancel, workflowRecover, workflowPrune])
