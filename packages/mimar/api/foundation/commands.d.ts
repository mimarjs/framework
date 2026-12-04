/** Where this copy of the framework keeps its guides. */
export declare function docsDirectory(): string;
export declare const builtInCommands: readonly (import("../console/command.ts").CommandDefinition<{
    readonly command: import("../console/command.ts").Arg<string | undefined>;
}, {}> | import("../console/command.ts").CommandDefinition<{
    readonly expression: import("../console/command.ts").Arg<string>;
}, {
    readonly json: import("../console/command.ts").Flag<boolean>;
}> | import("../console/command.ts").CommandDefinition<{
    readonly topic: import("../console/command.ts").Arg<string | undefined>;
}, {
    readonly path: import("../console/command.ts").Flag<boolean>;
}> | import("../console/command.ts").CommandDefinition<{}, {
    readonly host: import("../console/command.ts").Flag<string | undefined>;
    readonly port: import("../console/command.ts").Flag<number | undefined>;
}> | import("../console/command.ts").CommandDefinition<{}, {
    readonly json: import("../console/command.ts").Flag<boolean>;
}> | import("../console/command.ts").CommandDefinition<{}, {
    readonly json: import("../console/command.ts").Flag<boolean>;
    readonly middleware: import("../console/command.ts").Flag<boolean>;
}> | import("../console/command.ts").CommandDefinition<{}, {
    readonly show: import("../console/command.ts").Flag<boolean>;
    readonly force: import("../console/command.ts").Flag<boolean>;
}> | import("../console/command.ts").CommandDefinition<{}, {}>)[];
