// What `.withExceptions((exceptions) => …)` and a provider's `app.exceptions()` receive, with Laravel's method names.
import type { HttpRequest, HttpResponse } from '../http/index.ts'

type ErrorClass<E extends Error = Error> = abstract new (...args: never[]) => E

export type ReportHook = (error: unknown, information: Readonly<Record<string, unknown>>) => void | Promise<void>

export class Exceptions {
    readonly #reporters: ReportHook[] = []
    readonly #ignored: ErrorClass[] = []
    readonly #renderers: {
        type: ErrorClass
        render: (error: never, request: HttpRequest<unknown>) => HttpResponse | Promise<HttpResponse>
    }[] = []
    readonly #dontFlash: string[] = ['password', 'passwordConfirmation', 'currentPassword']

    /** Calls `hook` for every reported error (send it to Sentry, page someone). */
    report(hook: ReportHook): void {
        this.#reporters.push(hook)
    }

    /** Errors of these classes are never reported. */
    dontReport(...types: ErrorClass[]): void {
        this.#ignored.push(...types)
    }

    /**
     * Renders errors of `type` yourself. The first matching renderer wins; a second one for the same class replaces the
     * first, so the application's renderer replaces a package's.
     */
    render<E extends Error>(
        type: ErrorClass<E>,
        render: (error: E, request: HttpRequest<unknown>) => HttpResponse | Promise<HttpResponse>,
    ): void {
        const entry = { type, render: render as (error: never, request: HttpRequest<unknown>) => HttpResponse }
        const index = this.#renderers.findIndex((existing) => existing.type === type)
        if (index === -1) this.#renderers.push(entry)
        else this.#renderers[index] = entry
    }

    /** Fields never flashed back to a form after a validation error (password fields are already on the list). */
    dontFlash(...fields: string[]): void {
        this.#dontFlash.push(...fields)
    }

    shouldReport(error: unknown): boolean {
        return !this.#ignored.some((type) => error instanceof type)
    }

    get reporters(): readonly ReportHook[] {
        return this.#reporters
    }

    get flashExceptions(): readonly string[] {
        return this.#dontFlash
    }

    async renderFor(error: unknown, request: HttpRequest<unknown>): Promise<HttpResponse | null> {
        const match = this.#renderers.find((entry) => error instanceof entry.type)
        return match ? await match.render(error as never, request) : null
    }
}
