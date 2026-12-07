/** workflow:recover: schedule it every five minutes, `schedule.command(workflowRecover).everyFiveMinutes()`. */
export declare const workflowRecover: import("../console/command.ts").CommandDefinition<{}, {}>;
/** workflow:prune: schedule it daily, `schedule.command(workflowPrune).daily()`. */
export declare const workflowPrune: import("../console/command.ts").CommandDefinition<{}, {
    readonly hours: import("../console/command.ts").Flag<number>;
}>;
/** The workflow commands, which the application registers. */
export declare const workflowCommands: readonly (import("../console/command.ts").CommandDefinition<{
    readonly id: import("../console/command.ts").Arg<string>;
}, {
    readonly json: import("../console/command.ts").Flag<boolean>;
}> | import("../console/command.ts").CommandDefinition<{
    readonly ids: import("../console/command.ts").Arg<string>;
}, {}> | import("../console/command.ts").CommandDefinition<{
    readonly ids: import("../console/command.ts").Arg<string | undefined>;
}, {
    readonly status: import("../console/command.ts").Flag<"cancelled" | "completed" | "failed" | "pending" | "running" | "waiting" | undefined>;
    readonly name: import("../console/command.ts").Flag<string | undefined>;
    readonly attribute: import("../console/command.ts").Flag<string | undefined>;
    readonly limit: import("../console/command.ts").Flag<number>;
    readonly reason: import("../console/command.ts").Flag<string | undefined>;
    readonly force: import("../console/command.ts").Flag<boolean>;
}> | import("../console/command.ts").CommandDefinition<{}, {
    readonly status: import("../console/command.ts").Flag<"cancelled" | "completed" | "failed" | "pending" | "running" | "waiting" | undefined>;
    readonly name: import("../console/command.ts").Flag<string | undefined>;
    readonly attribute: import("../console/command.ts").Flag<string | undefined>;
    readonly limit: import("../console/command.ts").Flag<number>;
    readonly json: import("../console/command.ts").Flag<boolean>;
}> | import("../console/command.ts").CommandDefinition<{}, {
    readonly hours: import("../console/command.ts").Flag<number>;
}> | import("../console/command.ts").CommandDefinition<{}, {}>)[];
