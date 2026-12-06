// The Inertia tests' application: the fixture's pages, the Inertia middleware on the web stack, and a test's routes.
import { join } from 'node:path'
import { Application, type ApplicationBuilder } from 'mimarjs'
import { inertia, type InertiaOptions } from 'mimarjs/inertia'
import type { RouteFile } from 'mimarjs/routing'
import { createTestApp, type TestApplication } from 'mimarjs/testing'

/** The fixture application: its pages are in resources/js/pages. */
export const fixture = join(import.meta.dirname, '../fixtures/inertia-app')

export interface AppOptions {
    /** The middleware's options: shared props, the version, the error page. */
    inertia?: InertiaOptions
    env?: Record<string, string>
    /** More setup, such as error renderers. */
    configure?: (builder: ApplicationBuilder) => ApplicationBuilder
}

/** A test application whose web routes are `routes`, with the Inertia middleware appended to the web stack. */
export async function inertiaApp(routes: RouteFile, options: AppOptions = {}): Promise<TestApplication> {
    let builder = Application.configure({ basePath: fixture })
        .withMiddleware((middleware) => {
            middleware.web.append(inertia.middleware(options.inertia ?? {}))
        })
        .withRouting((routing) => {
            routing.web(routes)
        })
    if (options.configure) builder = options.configure(builder)
    const test = await createTestApp(builder.create(), { env: { LOG_CHANNEL: 'null', ...options.env } })
    return test.withoutVite()
}

/** The headers the Inertia client sends with a visit (the version only when the page has one). */
export function visit(version?: string): Record<string, string> {
    return {
        'x-inertia': 'true',
        'x-requested-with': 'XMLHttpRequest',
        accept: 'text/html, application/xhtml+xml',
        ...(version ? { 'x-inertia-version': version } : {}),
    }
}

/** The headers of a partial reload of `component`: only these props, or all but these. */
export function partial(component: string, filter: { only?: string[]; except?: string[]; reset?: string[] }): Record<string, string> {
    const headers: Record<string, string> = { ...visit(), 'x-inertia-partial-component': component }
    const only = [...(filter.only ?? []), ...(filter.reset ?? [])]
    if (only.length > 0) headers['x-inertia-partial-data'] = only.join(',')
    if (filter.except) headers['x-inertia-partial-except'] = filter.except.join(',')
    if (filter.reset) headers['x-inertia-reset'] = filter.reset.join(',')
    return headers
}
