// What `app.command(…)` returns: the exit code and the captured output, with assertions for tests.
import assert from 'node:assert/strict'

export class CommandResult {
    readonly command: string
    readonly exitCode: number
    readonly output: string
    readonly errorOutput: string

    constructor(command: string, exitCode: number, output: string, errorOutput: string) {
        this.command = command
        this.exitCode = exitCode
        this.output = output
        this.errorOutput = errorOutput
    }

    #describe(): string {
        return `\n--- output ---\n${this.output || '(none)'}\n--- errors ---\n${this.errorOutput || '(none)'}`
    }

    assertSuccessful(): this {
        if (this.exitCode !== 0) assert.fail(`"${this.command}" exited with ${this.exitCode}, not 0.${this.#describe()}`)
        return this
    }

    assertFailed(): this {
        if (this.exitCode === 0) assert.fail(`"${this.command}" succeeded, but it was expected to fail.${this.#describe()}`)
        return this
    }

    assertExitCode(code: number): this {
        if (this.exitCode !== code) assert.fail(`"${this.command}" exited with ${this.exitCode}, not ${code}.${this.#describe()}`)
        return this
    }

    assertOutputContains(text: string): this {
        if (!this.output.includes(text)) assert.fail(`The output of "${this.command}" does not contain "${text}".${this.#describe()}`)
        return this
    }

    assertErrorOutputContains(text: string): this {
        if (!this.errorOutput.includes(text))
            assert.fail(`The error output of "${this.command}" does not contain "${text}".${this.#describe()}`)
        return this
    }
}
