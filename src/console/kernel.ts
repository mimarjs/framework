// The console kernel: parses a command line, runs the command in its own scope, and turns the outcome into an exit code.
import diagnostics from 'node:diagnostics_channel'
import { parseArgs } from 'node:util'
import { logFields } from '../log/index.ts'
import { openScope, type ScopeApplication } from '../scope/index.ts'
import { formatList } from '../support/index.ts'
import type { AnyCommand, Arg, Flag, ParameterSpec } from './command.ts'
import { Io, type Verbosity } from './io.ts'

/** Publishes start, end and error events for every command: `mimar:console.command`. */
export const consoleCommandChannel = diagnostics.tracingChannel<{ name: string; argv: readonly string[] }>('mimar:console.command')

export interface RunOptions {
    stdout?: (text: string) => void
    stderr?: (text: string) => void
    /** Answers by question text (tests). With answers, prompts never wait for a person. */
    answers?: Readonly<Record<string, unknown>>
    /** Whether prompts may be shown. Default: standard input and output are terminals. */
    interactive?: boolean
    colors?: boolean
    /** APP_ENV, for confirmInProduction. */
    environment?: string
    signal?: AbortSignal
}

class UsageError extends Error {}

const globalFlags = {
    help: { type: 'boolean', short: 'h' },
    quiet: { type: 'boolean', short: 'q' },
    verbose: { type: 'boolean', short: 'v' },
    'no-interaction': { type: 'boolean', short: 'n' },
    'no-color': { type: 'boolean' },
    env: { type: 'string' },
} as const

const globalHelp: [string, string][] = [
    ['-h, --help', 'Show help for the command'],
    ['-q, --quiet', 'Write nothing but errors and JSON'],
    ['-v, --verbose', 'Write more, including stack traces'],
    ['-n, --no-interaction', 'Never ask a question; use defaults or fail'],
    ['--no-color', 'Write without colours'],
    ['--env=<name>', 'Run with APP_ENV set to <name>'],
]

function distance(a: string, b: string): number {
    const previous = Array.from({ length: b.length + 1 }, (_, index) => index)
    for (let i = 1; i <= a.length; i++) {
        let diagonal = previous[0]!
        previous[0] = i
        for (let j = 1; j <= b.length; j++) {
            const above = previous[j]!
            previous[j] = Math.min(previous[j]! + 1, previous[j - 1]! + 1, diagonal + (a[i - 1] === b[j - 1] ? 0 : 1))
            diagonal = above
        }
    }
    return previous[b.length]!
}

function convert(name: string, specification: ParameterSpec, raw: string): unknown {
    if (specification.kind === 'number') {
        const value = Number(raw)
        if (raw.trim() === '' || !Number.isFinite(value)) throw new UsageError(`${name} must be a number, not "${raw}".`)
        return value
    }
    if (specification.kind === 'enum' && !specification.values.includes(raw)) {
        throw new UsageError(`${name} must be one of ${formatList([...specification.values])}, not "${raw}".`)
    }
    return raw
}

export class ConsoleKernel {
    readonly #app: ScopeApplication
    readonly #commands = new Map<string, AnyCommand>()
    readonly #version: string

    constructor(app: ScopeApplication, commands: Iterable<AnyCommand> = [], version = '0.0.0') {
        this.#app = app
        this.#version = version
        for (const command of commands) this.register(command)
    }

    /** Registers a command. A command with the same name is replaced (so an application can override a framework command). */
    register(command: AnyCommand): void {
        this.#commands.set(command.name, command)
    }

    get(name: string): AnyCommand | undefined {
        return this.#commands.get(name)
    }

    all(): AnyCommand[] {
        return [...this.#commands.values()].sort((a, b) => (a.name < b.name ? -1 : 1))
    }

    /** Runs a command line and returns the exit code. */
    async run(argv: readonly string[], options: RunOptions = {}): Promise<number> {
        const stdout = options.stdout ?? ((text: string) => void process.stdout.write(text))
        const stderr = options.stderr ?? ((text: string) => void process.stderr.write(text))
        const [name, ...rest] = argv[0]?.startsWith('-') ? ['list', ...argv] : argv.length === 0 ? ['list'] : argv
        if (name === '--version' || rest.includes('--version') || rest.includes('-V')) {
            stdout(`Mimar ${this.#version}\n`)
            return 0
        }
        const command = this.#commands.get(name!)
        if (command === undefined) {
            const close = this.all()
                .filter((one) => !one.hidden && (distance(one.name, name!) <= 2 || one.name.startsWith(`${name}:`)))
                .map((one) => one.name)
            stderr(
                `The command "${name}" does not exist.${close.length > 0 ? ` Did you mean ${formatList(close, 5)}?` : ''} Run "npx mimar list" to see every command.\n`,
            )
            return 1
        }

        let parsed: ReturnType<typeof parseArgs>
        try {
            parsed = parseArgs({
                args: [...rest],
                options: { ...globalFlags, ...this.#flagOptions(command) },
                allowPositionals: true,
                allowNegative: true,
                strict: true,
            })
        } catch (error) {
            stderr(`${(error as Error).message.replace(/^.*?: /, '')}\n\n${this.help(command)}`)
            return 2
        }
        const values = parsed.values as Record<string, unknown>
        if (values.help === true) {
            stdout(this.help(command))
            return 0
        }
        const verbosity: Verbosity = values.quiet ? 'quiet' : values.verbose ? 'verbose' : 'normal'
        // hasColors() honours NO_COLOR and FORCE_COLOR
        const colors = options.colors ?? (values['no-color'] !== true && process.stdout.isTTY === true && process.stdout.hasColors())
        const interactive =
            values['no-interaction'] === true
                ? false
                : (options.interactive ?? (process.stdin.isTTY === true && process.stdout.isTTY === true))

        let args: Record<string, unknown>
        let flags: Record<string, unknown>
        try {
            args = this.#args(command, parsed.positionals)
            flags = this.#flags(command, values)
        } catch (error) {
            if (!(error instanceof UsageError)) throw error
            stderr(`${error.message}\n\n${this.help(command)}`)
            return 2
        }

        const controller = new AbortController()
        options.signal?.addEventListener('abort', () => controller.abort(options.signal?.reason), { once: true })
        const io = new Io({
            stdout,
            stderr,
            colors,
            interactive,
            verbosity,
            signal: controller.signal,
            ...(options.answers !== undefined ? { answers: options.answers } : {}),
            environment: options.environment ?? 'production',
            force: flags.force === true,
        })
        const handle = openScope(this.#app, 'command', {
            signal: controller.signal,
            slots: [logFields.entry({ command: { name: command.name } })],
        })
        const execute = () => Promise.resolve(command.run({ args, flags, io } as never))
        try {
            const result = await handle.run(() =>
                consoleCommandChannel.hasSubscribers && !command.longRunning
                    ? consoleCommandChannel.tracePromise(execute, { name: command.name, argv })
                    : execute(),
            )
            return typeof result === 'number' ? result : 0
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error)
            io.error(message)
            if (verbosity === 'verbose' && error instanceof Error && error.stack) stderr(`${error.stack}\n`)
            handle.run(() => this.#app.report(error, { command: command.name }))
            return 1
        } finally {
            await handle.finish()
        }
    }

    /** The help text of a command. */
    help(command: AnyCommand): string {
        const args = Object.entries(command.args as Record<string, Arg<unknown>>)
        const flags = Object.entries(command.flags as Record<string, Flag<unknown>>)
        const usage = args.map(([name, one]) => {
            const label = `${name}${one.spec.variadic ? '...' : ''}`
            return one.spec.optional ? `[${label}]` : `<${label}>`
        })
        const lines = [
            'Description:',
            `  ${command.description}`,
            '',
            'Usage:',
            `  ${[command.name, flags.length > 0 ? '[options]' : '', ...usage].filter(Boolean).join(' ')}`,
        ]
        const rows = (entries: [string, string][]) => {
            const width = Math.max(...entries.map(([left]) => left.length))
            return entries.map(([left, right]) => `  ${left.padEnd(width)}  ${right}`)
        }
        if (args.length > 0) {
            lines.push('', 'Arguments:')
            lines.push(
                ...rows(
                    args.map(([name, one]) => [
                        name,
                        `${one.spec.description}${one.spec.hasDefault ? ` (default: ${JSON.stringify(one.spec.defaultValue)})` : ''}`,
                    ]),
                ),
            )
        }
        const options: [string, string][] = flags.map(([name, one]) => {
            const short = one.spec.short ? `-${one.spec.short}, ` : ''
            const value = one.spec.kind === 'boolean' ? '' : one.spec.kind === 'enum' ? `=<${one.spec.values.join('|')}>` : '=<value>'
            const extra =
                one.spec.hasDefault && one.spec.kind !== 'boolean'
                    ? ` (default: ${JSON.stringify(one.spec.defaultValue)})`
                    : one.spec.repeatable
                      ? ' (repeatable)'
                      : ''
            return [`${short}--${name}${value}`, `${one.spec.description}${extra}`]
        })
        lines.push('', 'Options:', ...rows([...options, ...globalHelp]))
        return `${lines.join('\n')}\n`
    }

    /** The `list` output: every visible command, grouped by the part before the colon. */
    listing(): string {
        const visible = this.all().filter((command) => !command.hidden)
        const width = Math.max(...visible.map((command) => command.name.length))
        const lines = [`Mimar ${this.#version}`, '', 'Usage:', '  npx mimar <command> [options] [arguments]', '', 'Available commands:']
        let group = ''
        for (const command of visible) {
            const prefix = command.name.includes(':') ? command.name.split(':')[0]! : ''
            if (prefix !== group) {
                group = prefix
                lines.push(` ${group}`)
            }
            lines.push(`  ${command.name.padEnd(width)}  ${command.description}`)
        }
        return `${lines.join('\n')}\n`
    }

    #flagOptions(command: AnyCommand): Record<string, { type: 'string' | 'boolean'; short?: string; multiple?: boolean }> {
        const options: Record<string, { type: 'string' | 'boolean'; short?: string; multiple?: boolean }> = {}
        for (const [name, one] of Object.entries(command.flags as Record<string, Flag<unknown>>)) {
            options[name] = {
                type: one.spec.kind === 'boolean' ? 'boolean' : 'string',
                ...(one.spec.short ? { short: one.spec.short } : {}),
                ...(one.spec.repeatable ? { multiple: true } : {}),
            }
        }
        return options
    }

    #args(command: AnyCommand, positionals: readonly string[]): Record<string, unknown> {
        const entries = Object.entries(command.args as Record<string, Arg<unknown>>)
        const result: Record<string, unknown> = {}
        let index = 0
        for (const [name, one] of entries) {
            if (one.spec.variadic) {
                const remaining = positionals.slice(index)
                if (remaining.length === 0 && !one.spec.optional) throw new UsageError(`The argument ${name} is missing.`)
                result[name] = remaining.map((raw) => convert(`The argument ${name}`, one.spec, raw))
                index = positionals.length
                continue
            }
            const raw = positionals[index++]
            if (raw === undefined) {
                if (!one.spec.optional) throw new UsageError(`The argument ${name} is missing.`)
                result[name] = one.spec.hasDefault ? one.spec.defaultValue : undefined
                continue
            }
            result[name] = convert(`The argument ${name}`, one.spec, raw)
        }
        if (index < positionals.length) {
            throw new UsageError(
                `Too many arguments: ${positionals
                    .slice(index)
                    .map((value) => `"${value}"`)
                    .join(', ')}.`,
            )
        }
        return result
    }

    #flags(command: AnyCommand, values: Record<string, unknown>): Record<string, unknown> {
        const result: Record<string, unknown> = {}
        for (const [name, one] of Object.entries(command.flags as Record<string, Flag<unknown>>)) {
            const raw = values[name]
            if (raw === undefined) {
                if (!one.spec.optional && !one.spec.hasDefault) throw new UsageError(`The option --${name} is required.`)
                result[name] = one.spec.hasDefault ? one.spec.defaultValue : one.spec.repeatable ? [] : undefined
                continue
            }
            if (one.spec.kind === 'boolean') result[name] = raw
            else if (Array.isArray(raw)) result[name] = raw.map((item) => convert(`--${name}`, one.spec, String(item)))
            else result[name] = convert(`--${name}`, one.spec, String(raw))
        }
        return result
    }
}
