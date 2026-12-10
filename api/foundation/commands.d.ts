/** Where this copy of the framework keeps its guides. */
export declare function docsDirectory(): string;
export declare const builtInCommands: readonly (import("../console/command.ts").CommandDefinition<{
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
}> | import("../console/command.ts").CommandDefinition<{
    readonly store: import("../console/command.ts").Arg<string | undefined>;
}, {}> | import("../console/command.ts").CommandDefinition<{
    readonly key: import("../console/command.ts").Arg<string>;
    readonly store: import("../console/command.ts").Arg<string | undefined>;
}, {}> | import("../console/command.ts").CommandDefinition<{
    readonly name: import("../console/command.ts").Arg<string>;
}, {
    readonly resource: import("../console/command.ts").Flag<boolean>;
    readonly api: import("../console/command.ts").Flag<boolean>;
    readonly force: import("../console/command.ts").Flag<boolean>;
}> | import("../console/command.ts").CommandDefinition<{
    readonly name: import("../console/command.ts").Arg<string>;
}, {
    readonly force: import("../console/command.ts").Flag<boolean>;
}> | import("../console/command.ts").CommandDefinition<{
    readonly name: import("../console/command.ts").Arg<string>;
}, {
    readonly command: import("../console/command.ts").Flag<string | undefined>;
    readonly force: import("../console/command.ts").Flag<boolean>;
}> | import("../console/command.ts").CommandDefinition<{
    readonly name: import("../console/command.ts").Arg<string>;
}, {
    readonly unit: import("../console/command.ts").Flag<boolean>;
    readonly feature: import("../console/command.ts").Flag<boolean>;
    readonly force: import("../console/command.ts").Flag<boolean>;
}> | import("../console/command.ts").CommandDefinition<{
    readonly name: import("../console/command.ts").Arg<string>;
}, {
    readonly create: import("../console/command.ts").Flag<string | undefined>;
    readonly table: import("../console/command.ts").Flag<string | undefined>;
}> | import("../console/command.ts").CommandDefinition<{
    readonly name: import("../console/command.ts").Arg<string>;
}, {
    readonly table: import("../console/command.ts").Flag<string | undefined>;
    readonly migration: import("../console/command.ts").Flag<boolean>;
    readonly policy: import("../console/command.ts").Flag<boolean>;
    readonly force: import("../console/command.ts").Flag<boolean>;
}> | import("../console/command.ts").CommandDefinition<{
    readonly model: import("../console/command.ts").Arg<string>;
}, {
    readonly force: import("../console/command.ts").Flag<boolean>;
}> | import("../console/command.ts").CommandDefinition<{
    readonly name: import("../console/command.ts").Arg<string>;
}, {
    readonly name: import("../console/command.ts").Flag<string | undefined>;
    readonly force: import("../console/command.ts").Flag<boolean>;
}> | import("../console/command.ts").CommandDefinition<{
    readonly name: import("../console/command.ts").Arg<string>;
}, {
    readonly event: import("../console/command.ts").Flag<string>;
    readonly queued: import("../console/command.ts").Flag<boolean>;
    readonly force: import("../console/command.ts").Flag<boolean>;
}> | import("../console/command.ts").CommandDefinition<{
    readonly name: import("../console/command.ts").Arg<string>;
}, {
    readonly name: import("../console/command.ts").Flag<string | undefined>;
    readonly queued: import("../console/command.ts").Flag<boolean>;
    readonly force: import("../console/command.ts").Flag<boolean>;
}> | import("../console/command.ts").CommandDefinition<{
    readonly name: import("../console/command.ts").Arg<string>;
}, {
    readonly name: import("../console/command.ts").Flag<string | undefined>;
    readonly global: import("../console/command.ts").Flag<boolean>;
    readonly force: import("../console/command.ts").Flag<boolean>;
}> | import("../console/command.ts").CommandDefinition<{
    readonly section: import("../console/command.ts").Arg<string>;
}, {
    readonly json: import("../console/command.ts").Flag<boolean>;
}> | import("../console/command.ts").CommandDefinition<{
    readonly section: import("../console/command.ts").Arg<string | undefined>;
}, {
    readonly all: import("../console/command.ts").Flag<boolean>;
    readonly force: import("../console/command.ts").Flag<boolean>;
}> | import("../console/command.ts").CommandDefinition<{
    readonly features: import("../console/command.ts").Arg<string[]>;
}, {
    readonly except: import("../console/command.ts").Flag<string[]>;
    readonly 'except-defined': import("../console/command.ts").Flag<boolean>;
}> | import("../console/command.ts").CommandDefinition<{
    readonly name: import("../console/command.ts").Arg<string | undefined>;
}, {
    readonly connection: import("../console/command.ts").Flag<string | undefined>;
    readonly force: import("../console/command.ts").Flag<boolean>;
}> | import("../console/command.ts").CommandDefinition<{
    readonly connection: import("../console/command.ts").Arg<string | undefined>;
}, {
    readonly queue: import("../console/command.ts").Flag<string | undefined>;
    readonly concurrency: import("../console/command.ts").Flag<number>;
    readonly sleep: import("../console/command.ts").Flag<number>;
    readonly 'max-jobs': import("../console/command.ts").Flag<number | undefined>;
    readonly 'max-time': import("../console/command.ts").Flag<number | undefined>;
    readonly 'stop-when-empty': import("../console/command.ts").Flag<boolean>;
}> | import("../console/command.ts").CommandDefinition<{
    readonly id: import("../console/command.ts").Arg<string>;
}, {}> | import("../console/command.ts").CommandDefinition<{
    readonly queue: import("../console/command.ts").Arg<string | undefined>;
}, {
    readonly connection: import("../console/command.ts").Flag<string | undefined>;
    readonly force: import("../console/command.ts").Flag<boolean>;
}> | import("../console/command.ts").CommandDefinition<{
    readonly queue: import("../console/command.ts").Arg<string | undefined>;
}, {
    readonly connection: import("../console/command.ts").Flag<string | undefined>;
}> | import("../console/command.ts").CommandDefinition<{
    readonly queues: import("../console/command.ts").Arg<string | undefined>;
}, {
    readonly json: import("../console/command.ts").Flag<boolean>;
}> | import("../console/command.ts").CommandDefinition<{
    readonly name: import("../console/command.ts").Arg<string | undefined>;
}, {}> | import("../console/command.ts").CommandDefinition<{
    readonly files: import("../console/command.ts").Arg<string[]>;
}, {
    readonly filter: import("../console/command.ts").Flag<string | undefined>;
    readonly watch: import("../console/command.ts").Flag<boolean>;
    readonly concurrency: import("../console/command.ts").Flag<number | undefined>;
    readonly coverage: import("../console/command.ts").Flag<boolean>;
}> | import("../console/command.ts").CommandDefinition<{
    readonly command: import("../console/command.ts").Arg<string | undefined>;
}, {}> | import("../console/command.ts").CommandDefinition<{
    readonly model: import("../console/command.ts").Arg<string>;
}, {
    readonly json: import("../console/command.ts").Flag<boolean>;
}> | import("../console/command.ts").CommandDefinition<{
    readonly expression: import("../console/command.ts").Arg<string>;
}, {
    readonly json: import("../console/command.ts").Flag<boolean>;
}> | import("../console/command.ts").CommandDefinition<{
    readonly topic: import("../console/command.ts").Arg<string | undefined>;
}, {
    readonly path: import("../console/command.ts").Flag<boolean>;
}> | import("../console/command.ts").CommandDefinition<{}, {
    readonly status: import("../console/command.ts").Flag<"cancelled" | "completed" | "failed" | "pending" | "running" | "waiting" | undefined>;
    readonly name: import("../console/command.ts").Flag<string | undefined>;
    readonly attribute: import("../console/command.ts").Flag<string | undefined>;
    readonly limit: import("../console/command.ts").Flag<number>;
    readonly json: import("../console/command.ts").Flag<boolean>;
}> | import("../console/command.ts").CommandDefinition<{}, {
    readonly hours: import("../console/command.ts").Flag<number>;
}> | import("../console/command.ts").CommandDefinition<{}, {
    readonly json: import("../console/command.ts").Flag<boolean>;
    readonly only: import("../console/command.ts").Flag<string | undefined>;
}> | import("../console/command.ts").CommandDefinition<{}, {
    readonly connection: import("../console/command.ts").Flag<string | undefined>;
    readonly json: import("../console/command.ts").Flag<boolean>;
}> | import("../console/command.ts").CommandDefinition<{}, {
    readonly connection: import("../console/command.ts").Flag<string | undefined>;
    readonly force: import("../console/command.ts").Flag<boolean>;
}> | import("../console/command.ts").CommandDefinition<{}, {
    readonly connection: import("../console/command.ts").Flag<string | undefined>;
    readonly seed: import("../console/command.ts").Flag<boolean>;
    readonly force: import("../console/command.ts").Flag<boolean>;
}> | import("../console/command.ts").CommandDefinition<{}, {
    readonly connection: import("../console/command.ts").Flag<string | undefined>;
    readonly pending: import("../console/command.ts").Flag<boolean>;
    readonly json: import("../console/command.ts").Flag<boolean>;
}> | import("../console/command.ts").CommandDefinition<{}, {
    readonly connection: import("../console/command.ts").Flag<string | undefined>;
    readonly prune: import("../console/command.ts").Flag<boolean>;
}> | import("../console/command.ts").CommandDefinition<{}, {
    readonly host: import("../console/command.ts").Flag<string | undefined>;
    readonly port: import("../console/command.ts").Flag<number | undefined>;
    readonly vite: import("../console/command.ts").Flag<boolean>;
    readonly queue: import("../console/command.ts").Flag<boolean>;
    readonly reverb: import("../console/command.ts").Flag<boolean>;
}> | import("../console/command.ts").CommandDefinition<{}, {
    readonly force: import("../console/command.ts").Flag<boolean>;
}> | import("../console/command.ts").CommandDefinition<{}, {
    readonly except: import("../console/command.ts").Flag<string | undefined>;
}> | import("../console/command.ts").CommandDefinition<{}, {
    readonly json: import("../console/command.ts").Flag<boolean>;
}> | import("../console/command.ts").CommandDefinition<{}, {
    readonly hours: import("../console/command.ts").Flag<number>;
    readonly unfinished: import("../console/command.ts").Flag<number | undefined>;
    readonly cancelled: import("../console/command.ts").Flag<number | undefined>;
}> | import("../console/command.ts").CommandDefinition<{}, {
    readonly host: import("../console/command.ts").Flag<string | undefined>;
    readonly port: import("../console/command.ts").Flag<number | undefined>;
    readonly debug: import("../console/command.ts").Flag<boolean>;
}> | import("../console/command.ts").CommandDefinition<{}, {
    readonly host: import("../console/command.ts").Flag<string | undefined>;
    readonly port: import("../console/command.ts").Flag<number | undefined>;
    readonly workers: import("../console/command.ts").Flag<string | undefined>;
}> | import("../console/command.ts").CommandDefinition<{}, {
    readonly json: import("../console/command.ts").Flag<boolean>;
    readonly middleware: import("../console/command.ts").Flag<boolean>;
}> | import("../console/command.ts").CommandDefinition<{}, {
    readonly check: import("../console/command.ts").Flag<boolean>;
    readonly verbose: import("../console/command.ts").Flag<boolean>;
}> | import("../console/command.ts").CommandDefinition<{}, {
    readonly show: import("../console/command.ts").Flag<boolean>;
    readonly force: import("../console/command.ts").Flag<boolean>;
}> | import("../console/command.ts").CommandDefinition<{}, {
    readonly secret: import("../console/command.ts").Flag<string | undefined>;
    readonly 'with-secret': import("../console/command.ts").Flag<boolean>;
    readonly retry: import("../console/command.ts").Flag<number | undefined>;
}> | import("../console/command.ts").CommandDefinition<{}, {}>)[];
