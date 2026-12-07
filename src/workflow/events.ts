// The events a run dispatches when it ends: `RunCompleted` when its workflow returns, `RunFailed` when it fails for
// good (after the workflow's `failed` hook), and `RunCancelled` when `workflow.cancel()` or `workflow:cancel` cancels
// it. Listeners of the first two run with the context values the run started with; listeners of `RunCancelled` run in
// the context of the code that cancelled the run.
import { defineEvent } from '../events/index.ts'

/** Dispatched when a run's workflow returns. */
export const RunCompleted = defineEvent<{ readonly runId: string; readonly workflow: string }>('workflow:completed')

/** Dispatched when a run fails for good, after the workflow's `failed` hook. The failure is also reported. */
export const RunFailed = defineEvent<{ readonly runId: string; readonly workflow: string; readonly error: string }>('workflow:failed')

/** Dispatched when `workflow.cancel()` or `workflow:cancel` cancels a run, with the reason given, or null. */
export const RunCancelled = defineEvent<{ readonly runId: string; readonly workflow: string; readonly reason: string | null }>(
    'workflow:cancelled',
)

/** The events of runs, which the application registers. */
export const runEvents = Object.freeze([RunCompleted, RunFailed, RunCancelled])
