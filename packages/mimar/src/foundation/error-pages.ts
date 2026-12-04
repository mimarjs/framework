// The application's error pages: resources/views/errors/404.ts, 4xx.ts, 5xx.ts, 419.ts, 503.ts…, each default-exporting
// `(error: ErrorPage) => Html`. The exact status wins over its class.
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { ErrorPage, Html } from '../view/index.ts'

export type ErrorPageView = (error: ErrorPage) => Html | string

/** Loads the error pages of an application. Returns the problems for files that do not export a view. */
export async function loadErrorPages(basePath: string): Promise<{ pages: Map<string, ErrorPageView>; problems: string[] }> {
    const pages = new Map<string, ErrorPageView>()
    const problems: string[] = []
    const directory = join(basePath, 'resources', 'views', 'errors')
    if (!existsSync(directory)) return { pages, problems }
    for (const file of readdirSync(directory).sort()) {
        const match = /^(\d{3}|[45]xx)\.ts$/.exec(file)
        if (match === null) continue
        const module = (await import(pathToFileURL(join(directory, file)).href)) as { default?: unknown }
        if (typeof module.default !== 'function') {
            problems.push(`resources/views/errors/${file} must default-export a view: export default (error: ErrorPage) => html\`…\`.`)
            continue
        }
        pages.set(match[1]!, module.default as ErrorPageView)
    }
    return { pages, problems }
}

/** The page for a status: the exact one, else its class (4xx, 5xx). */
export function pageFor(pages: ReadonlyMap<string, ErrorPageView>, status: number): ErrorPageView | undefined {
    return pages.get(String(status)) ?? pages.get(`${Math.floor(status / 100)}xx`)
}
