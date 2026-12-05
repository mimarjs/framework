// What inertia.render() returns: a response that knows its page component and props, and becomes the page (JSON for an
// Inertia visit, the root view for a first visit) in inertia.middleware(), where the request's headers say which props
// to resolve.
import type { CookieOptions } from '../http/index.ts'
import { HttpResponse } from '../http/index.ts'
import type { JsonValue } from '../support/index.ts'

export class InertiaResponse<Component extends string = string, Props extends object = object> extends HttpResponse<{
    readonly component: Component
    readonly props: Props
}> {
    /** The page component, as the client resolves it: `Posts/Show`. */
    readonly component: Component
    /** The page's own props, before the middleware resolves them. */
    readonly props: Props

    constructor(component: Component, props: Props, base?: HttpResponse) {
        super(base?.statusCode ?? 200, { kind: 'empty' }, base?.headers ?? {}, {
            cookies: base?.cookies ?? [],
            session: base?.session ?? [],
        })
        this.component = component
        this.props = props
    }

    /** The same page over a changed response: a header, a cookie or a status set on the result of render(). */
    #keep(response: HttpResponse): InertiaResponse<Component, Props> {
        return new InertiaResponse(this.component, this.props, response)
    }

    override cookie(name: string, value: string, options: CookieOptions = {}): InertiaResponse<Component, Props> {
        return this.#keep(super.cookie(name, value, options))
    }

    override withoutCookie(name: string, options: Pick<CookieOptions, 'path' | 'domain'> = {}): InertiaResponse<Component, Props> {
        return this.#keep(super.withoutCookie(name, options))
    }

    override with(key: string, value: JsonValue): InertiaResponse<Component, Props> {
        return this.#keep(super.with(key, value))
    }

    override withErrors(errors: Readonly<Record<string, string | readonly string[]>>, bag = 'default'): InertiaResponse<Component, Props> {
        return this.#keep(super.withErrors(errors, bag))
    }

    override withInput(except: readonly string[] = []): InertiaResponse<Component, Props> {
        return this.#keep(super.withInput(except))
    }

    override status(code: number): InertiaResponse<Component, Props> {
        return this.#keep(super.status(code))
    }

    override header(name: string, value: string): InertiaResponse<Component, Props> {
        return this.#keep(super.header(name, value))
    }

    override withHeaders(headers: Readonly<Record<string, string>>): InertiaResponse<Component, Props> {
        return this.#keep(super.withHeaders(headers))
    }

    override withoutHeader(name: string): InertiaResponse<Component, Props> {
        return this.#keep(super.withoutHeader(name))
    }
}
