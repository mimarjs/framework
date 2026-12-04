import { STATUS_CODES } from 'node:http'

export interface MimarErrorOptions {
    /** The HTTP status the error renders as. Without one, an error renders as 500. */
    status?: number
    /** Values logged with the error. Never shown to the user. */
    context?: Record<string, unknown>
    cause?: unknown
}

/**
 * The base of every error the framework throws. `code` is stable across versions (`E_ROUTE_CONFLICT`), so tools and
 * tests can match on it; the message says what is wrong, where, and what to do.
 */
export class MimarError extends Error {
    readonly code: string
    status?: number
    context?: Record<string, unknown>

    constructor(code: string, message: string, options: MimarErrorOptions = {}) {
        super(message, options.cause === undefined ? undefined : { cause: options.cause })
        this.name = new.target.name
        this.code = code
        if (options.status !== undefined) this.status = options.status
        if (options.context !== undefined) this.context = options.context
    }
}

/** An error that is answered with an HTTP status: what `abort()` throws. */
export class HttpError extends MimarError {
    readonly headers: Readonly<Record<string, string>>

    /** `code` defaults to `E_HTTP_<status>`; subclasses name their own (`E_TOKEN_MISMATCH`). */
    constructor(status: number, message?: string, headers: Record<string, string> = {}, code?: string) {
        if (!Number.isInteger(status) || status < 400 || status > 599) {
            throw new MimarError(
                'E_INVALID_STATUS',
                `abort() takes an error status from 400 to 599, not ${status}. Use a redirect or a response for other statuses.`,
            )
        }
        super(code ?? `E_HTTP_${status}`, message ?? STATUS_CODES[status] ?? 'Error', { status })
        this.headers = Object.freeze({ ...headers })
    }
}

/** Stops the request with an HTTP error status: `abort(404)`, `abort(403, 'Only the author can do that.')`. */
export function abort(status: number, message?: string, headers?: Record<string, string>): never {
    throw new HttpError(status, message, headers)
}

/** Aborts with `status` when `condition` is truthy. */
export function abortIf(condition: unknown, status: number, message?: string): asserts condition is false | null | undefined | 0 | '' {
    if (condition) abort(status, message)
}

/** Aborts with `status` unless `condition` is truthy. */
export function abortUnless(condition: unknown, status: number, message?: string): asserts condition {
    if (!condition) abort(status, message)
}

/** One problem found while starting the application. */
export interface StartupProblem {
    readonly code: string
    readonly message: string
    readonly file?: string
    readonly fix?: string
}

/** Every problem found while starting, reported together. */
export class StartupError extends MimarError {
    readonly problems: readonly StartupProblem[]

    constructor(problems: readonly StartupProblem[]) {
        const count = problems.length
        const lines = problems.map((problem, index) => {
            const [first = '', ...rest] = problem.message.split('\n')
            const indent = ' '.repeat(`  ${index + 1}. `.length)
            return [`  ${index + 1}. ${first}`, ...rest.map((line) => `${indent}${line}`)].join('\n')
        })
        super('E_STARTUP', `Mimar could not start. ${count} problem${count === 1 ? ' was' : 's were'} found:\n\n${lines.join('\n')}`)
        this.problems = Object.freeze([...problems])
    }
}
