export declare class CommandResult {
    #private;
    readonly command: string;
    readonly exitCode: number;
    readonly output: string;
    readonly errorOutput: string;
    constructor(command: string, exitCode: number, output: string, errorOutput: string);
    assertSuccessful(): this;
    assertFailed(): this;
    assertExitCode(code: number): this;
    assertOutputContains(text: string): this;
    assertErrorOutputContains(text: string): this;
}
