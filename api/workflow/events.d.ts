/** Dispatched when a run's workflow returns. */
export declare const RunCompleted: import("../events/event.ts").EventDefinition<{
    readonly runId: string;
    readonly workflow: string;
}>;
/** Dispatched when a run fails for good, after the workflow's `failed` hook. The failure is also reported. */
export declare const RunFailed: import("../events/event.ts").EventDefinition<{
    readonly runId: string;
    readonly workflow: string;
    readonly error: string;
}>;
/** Dispatched when `workflow.cancel()` or `workflow:cancel` cancels a run, with the reason given, or null. */
export declare const RunCancelled: import("../events/event.ts").EventDefinition<{
    readonly runId: string;
    readonly workflow: string;
    readonly reason: string | null;
}>;
/** The events of runs, which the application registers. */
export declare const runEvents: readonly import("../events/event.ts").EventDefinition<{
    readonly runId: string;
    readonly workflow: string;
}>[];
