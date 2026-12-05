// The `io` object a command receives: output, prompts, progress. Output goes to the streams it was given, so tests
// capture it; prompts are answered from a map in tests and refuse to block when nobody can answer.
import { styleText } from 'node:util'
import { MimarError } from '../errors/index.ts'

export type Verbosity = 'quiet' | 'normal' | 'verbose'

export interface IoOptions {
    stdout: (text: string) => void
    stderr: (text: string) => void
    colors: boolean
    /** Prompts can be shown: a terminal, and no --no-interaction. */
    interactive: boolean
    verbosity: Verbosity
    signal: AbortSignal
    /** Answers by question text, for tests. */
    answers?: Readonly<Record<string, unknown>>
    /** APP_ENV, for confirmInProduction. */
    environment: string
    /** --force was given: confirmInProduction does not ask. */
    force: boolean
}

export class PromptRequiredError extends MimarError {
    constructor(question: string, reason: string) {
        super(
            'E_PROMPT_REQUIRED',
            `The command needs an answer to "${question}", but it cannot ask: ${reason}. Pass the value as an argument or flag instead.`,
        )
    }
}

export interface Choice<V extends string> {
    readonly value: V
    readonly label?: string
    readonly hint?: string
}

type Format = Parameters<typeof styleText>[0]

export class Io {
    readonly #options: IoOptions

    constructor(options: IoOptions) {
        this.#options = options
    }

    get interactive(): boolean {
        return this.#options.interactive
    }

    get verbosity(): Verbosity {
        return this.#options.verbosity
    }

    /** Whether output is coloured: a terminal that shows colours, and no --no-color. */
    get colors(): boolean {
        return this.#options.colors
    }

    /** Aborted on Ctrl+C. Pass it to long work so it stops cleanly. */
    get signal(): AbortSignal {
        return this.#options.signal
    }

    #paint(format: Format, text: string): string {
        return this.#options.colors ? styleText(format, text, { validateStream: false }) : text
    }

    #out(text: string): void {
        if (this.#options.verbosity !== 'quiet') this.#options.stdout(text)
    }

    /** Raw text, no newline added. */
    write(text: string): void {
        this.#out(text)
    }

    line(text = ''): void {
        this.#out(`${text}\n`)
    }

    newLine(count = 1): void {
        this.#out('\n'.repeat(count))
    }

    info(text: string): void {
        this.#out(`${this.#paint('cyan', 'INFO')} ${text}\n`)
    }

    success(text: string): void {
        this.#out(`${this.#paint('green', 'DONE')} ${text}\n`)
    }

    warn(text: string): void {
        this.#options.stderr(`${this.#paint('yellow', 'WARN')} ${text}\n`)
    }

    error(text: string): void {
        this.#options.stderr(`${this.#paint('red', 'ERROR')} ${text}\n`)
    }

    /** Written only with --verbose. */
    debug(text: string): void {
        if (this.#options.verbosity === 'verbose') this.#options.stdout(`${this.#paint('gray', text)}\n`)
    }

    /** JSON for machines: always written, even with --quiet. */
    json(value: unknown): void {
        this.#options.stdout(
            `${JSON.stringify(value, (_key, inner: unknown) => (typeof inner === 'bigint' ? inner.toString() : inner), 2)}\n`,
        )
    }

    list(items: readonly string[]): void {
        for (const item of items) this.#out(`  • ${item}\n`)
    }

    /** An aligned table. */
    table(headers: readonly string[], rows: readonly (readonly unknown[])[]): void {
        const cells = rows.map((row) => row.map((cell) => (cell === null || cell === undefined ? '' : String(cell))))
        const widths = headers.map((header, index) => Math.max(header.length, ...cells.map((row) => (row[index] ?? '').length)))
        const render = (row: readonly string[]) => `  ${row.map((cell, index) => cell.padEnd(widths[index]!)).join('  ')}`.trimEnd()
        this.#out(`${this.#paint('bold', render(headers))}\n`)
        this.#out(`  ${widths.map((width) => '─'.repeat(width)).join('  ')}\n`)
        for (const row of cells) this.#out(`${render(row)}\n`)
    }

    #answer<T>(question: string, fallback: T | undefined): { found: true; value: T } | { found: false } {
        const answers = this.#options.answers
        if (answers !== undefined) {
            if (Object.hasOwn(answers, question)) return { found: true, value: answers[question] as T }
            throw new PromptRequiredError(question, 'the test gave no answer for it in `answers`')
        }
        if (!this.#options.interactive) {
            if (fallback !== undefined) return { found: true, value: fallback }
            throw new PromptRequiredError(question, 'it is not running in a terminal, or --no-interaction was given')
        }
        return { found: false }
    }

    async #clack() {
        return import('@clack/prompts')
    }

    #cancelled<T>(value: T | symbol, isCancel: (value: unknown) => value is symbol): T {
        if (isCancel(value)) throw new MimarError('E_PROMPT_CANCELLED', 'The question was cancelled.')
        return value
    }

    async ask(
        question: string,
        options: { default?: string; placeholder?: string; validate?: (value: string) => string | undefined } = {},
    ): Promise<string> {
        const given = this.#answer(question, options.default)
        if (given.found) return String(given.value)
        const clack = await this.#clack()
        const validate = options.validate
        return this.#cancelled<string>(
            await clack.text({
                message: question,
                ...(options.default !== undefined ? { defaultValue: options.default, initialValue: options.default } : {}),
                ...(options.placeholder !== undefined ? { placeholder: options.placeholder } : {}),
                ...(validate ? { validate: (value: string | undefined) => validate(value ?? '') } : {}),
            }),
            clack.isCancel,
        )
    }

    async secret(question: string): Promise<string> {
        const given = this.#answer<string>(question, undefined)
        if (given.found) return given.value
        const clack = await this.#clack()
        return this.#cancelled<string>(await clack.password({ message: question }), clack.isCancel)
    }

    async textarea(question: string, options: { default?: string } = {}): Promise<string> {
        const given = this.#answer(question, options.default)
        if (given.found) return String(given.value)
        const clack = await this.#clack()
        return this.#cancelled<string>(await clack.multiline({ message: question }), clack.isCancel)
    }

    async confirm(question: string, options: { default?: boolean } = {}): Promise<boolean> {
        const given = this.#answer(question, options.default)
        if (given.found) return Boolean(given.value)
        const clack = await this.#clack()
        return this.#cancelled<boolean>(await clack.confirm({ message: question, initialValue: options.default ?? false }), clack.isCancel)
    }

    async select<V extends string>(question: string, choices: readonly (V | Choice<V>)[], options: { default?: V } = {}): Promise<V> {
        const given = this.#answer(question, options.default)
        if (given.found) return given.value as V
        const clack = await this.#clack()
        const items = choices.map((choice) =>
            typeof choice === 'string'
                ? { value: choice, label: choice }
                : { value: choice.value, label: choice.label ?? choice.value, ...(choice.hint ? { hint: choice.hint } : {}) },
        )
        return this.#cancelled(
            await clack.select({
                message: question,
                options: items as never,
                ...(options.default ? { initialValue: options.default } : {}),
            }),
            clack.isCancel,
        ) as V
    }

    async multiselect<V extends string>(
        question: string,
        choices: readonly (V | Choice<V>)[],
        options: { default?: readonly V[] } = {},
    ): Promise<V[]> {
        const given = this.#answer(question, options.default ? [...options.default] : undefined)
        if (given.found) return given.value as V[]
        const clack = await this.#clack()
        const items = choices.map((choice) =>
            typeof choice === 'string' ? { value: choice, label: choice } : { value: choice.value, label: choice.label ?? choice.value },
        )
        return this.#cancelled(
            await clack.multiselect({ message: question, options: items as never, required: false }),
            clack.isCancel,
        ) as V[]
    }

    /** Asks, filtering the choices `source` returns as the person types. */
    async search<V extends string>(question: string, source: (term: string) => readonly V[] | Promise<readonly V[]>): Promise<V> {
        const given = this.#answer<V>(question, undefined)
        if (given.found) return given.value
        const clack = await this.#clack()
        const choices = await source('')
        return this.#cancelled(
            await clack.autocomplete({ message: question, options: choices.map((value) => ({ value, label: value })) as never }),
            clack.isCancel,
        ) as V
    }

    /** In production, asks before a destructive step; elsewhere, and with --force, goes ahead. */
    async confirmInProduction(message: string): Promise<boolean> {
        if (this.#options.environment !== 'production' || this.#options.force) return true
        if (!this.#options.interactive && this.#options.answers === undefined) {
            this.error(`${message} The application is in production. Run again with --force to go ahead.`)
            return false
        }
        return this.confirm(`${message} The application is in production. Continue?`, { default: false })
    }

    /** Runs `work` for each item, showing progress in a terminal. */
    async progress<T, R>(
        items: readonly T[],
        work: (item: T, index: number) => Promise<R>,
        options: { label?: string } = {},
    ): Promise<R[]> {
        const results: R[] = []
        const label = options.label ?? 'Working'
        const show = this.#options.interactive && this.#options.colors && this.#options.verbosity !== 'quiet'
        for (const [index, item] of items.entries()) {
            if (this.#options.signal.aborted) throw this.#options.signal.reason
            if (show) this.#options.stdout(`\r${label} ${index}/${items.length}`)
            results.push(await work(item, index))
        }
        if (show) this.#options.stdout(`\r${label} ${items.length}/${items.length}\n`)
        return results
    }

    /** Runs `work` behind a spinner in a terminal; prints the label once otherwise. */
    async spinner<R>(label: string, work: () => Promise<R>): Promise<R> {
        if (!(this.#options.interactive && this.#options.colors) || this.#options.verbosity === 'quiet') {
            this.#out(`${label}…\n`)
            return work()
        }
        const clack = await this.#clack()
        const indicator = clack.spinner()
        indicator.start(label)
        try {
            const result = await work()
            indicator.stop(label)
            return result
        } catch (error) {
            indicator.stop(`${label} failed`)
            throw error
        }
    }
}
