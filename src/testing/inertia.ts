// Assertions on Inertia page responses: the component, its props, and the page object's metadata.
import assert from 'node:assert/strict'
import type { InertiaPage } from '../inertia/index.ts'

/** Looks a dotted path up in the props: whether it is there, and its value. */
export function lookup(value: unknown, path: string): { found: boolean; value: unknown } {
    let current = value
    for (const key of path.split('.')) {
        if (current === null || typeof current !== 'object' || !Object.hasOwn(current, key)) return { found: false, value: undefined }
        current = (current as Record<string, unknown>)[key]
    }
    return { found: true, value: current }
}

function shown(value: unknown): string {
    const text = JSON.stringify(value)
    return text === undefined ? String(value) : text.length > 500 ? `${text.slice(0, 500)}…` : text
}

/** An Inertia page, to assert on: `response.assertInertia('Posts/Show', (page) => page.has('post').where('post.title', 'Hello'))`. */
export class AssertableInertia {
    /** The page object, as the client receives it. */
    readonly page: InertiaPage
    readonly #label: string

    constructor(page: InertiaPage, label: string) {
        this.page = page
        this.#label = label
    }

    /** The page's props, or the value at a dotted path in them. */
    prop<T = unknown>(path?: string): T {
        return (path === undefined ? this.page.props : lookup(this.page.props, path).value) as T
    }

    component(name: string): this {
        assert.equal(this.page.component, name, `${this.#label} rendered ${this.page.component}, not ${name}.`)
        return this
    }

    url(url: string): this {
        assert.equal(this.page.url, url, `The page of ${this.#label} has the URL ${this.page.url}, not ${url}.`)
        return this
    }

    version(version: string): this {
        assert.equal(
            this.page.version,
            version,
            `The page of ${this.#label} has the asset version "${this.page.version}", not "${version}".`,
        )
        return this
    }

    /** The prop is there; with `length`, it is a list (or object) of that many items. */
    has(path: string, length?: number): this {
        const { found, value } = lookup(this.page.props, path)
        assert.ok(found, `The page of ${this.#label} has no prop ${path}. Its props: ${shown(this.page.props)}`)
        if (length !== undefined) {
            const size = Array.isArray(value)
                ? value.length
                : value !== null && typeof value === 'object'
                  ? Object.keys(value).length
                  : undefined
            assert.equal(size, length, `The prop ${path} of ${this.#label} has ${size ?? 'no'} items, not ${length}: ${shown(value)}`)
        }
        return this
    }

    /** The props are all there. */
    hasAll(...paths: string[]): this {
        for (const path of paths) this.has(path)
        return this
    }

    /** The prop is not there: left out of this response. */
    missing(path: string): this {
        const { found, value } = lookup(this.page.props, path)
        assert.ok(!found, `The page of ${this.#label} has the prop ${path}, which should be missing: ${shown(value)}`)
        return this
    }

    missingAll(...paths: string[]): this {
        for (const path of paths) this.missing(path)
        return this
    }

    /** The prop has this value (as the client receives it: dates as strings), or passes the check. */
    where(path: string, expected: unknown): this {
        const { found, value } = lookup(this.page.props, path)
        assert.ok(found, `The page of ${this.#label} has no prop ${path}. Its props: ${shown(this.page.props)}`)
        if (typeof expected === 'function') {
            assert.ok(
                (expected as (value: unknown) => unknown)(value),
                `The prop ${path} of ${this.#label} failed the check: ${shown(value)}`,
            )
        } else {
            assert.deepStrictEqual(value, expected, `The prop ${path} of ${this.#label} is not the expected value.`)
        }
        return this
    }

    /** The props of a deferred group the page lists, which the client loads after it shows. */
    deferred(group: string, props: readonly string[]): this {
        assert.deepStrictEqual(
            this.page.deferredProps?.[group],
            [...props],
            `The page of ${this.#label} defers ${shown(this.page.deferredProps ?? {})}, not ${shown({ [group]: props })}.`,
        )
        return this
    }

    /** `page.flash` has the key, with the value when given. */
    hasFlash(key: string, ...value: [unknown?]): this {
        const found = lookup(this.page.flash ?? {}, key)
        assert.ok(found.found, `The page of ${this.#label} has no flash data ${key}. Its flash: ${shown(this.page.flash ?? {})}`)
        if (value.length > 0)
            assert.deepStrictEqual(found.value, value[0], `The flash data ${key} of ${this.#label} is not the expected value.`)
        return this
    }

    missingFlash(key: string): this {
        assert.ok(
            !lookup(this.page.flash ?? {}, key).found,
            `The page of ${this.#label} has the flash data ${key}, which should be missing.`,
        )
        return this
    }
}

/** The page object of a response: the JSON of an Inertia visit, or the one a first visit embeds in its HTML. */
export function pageOf(text: string, inertia: boolean, label: string): InertiaPage {
    let page: unknown
    if (inertia) {
        try {
            page = JSON.parse(text)
        } catch {}
    } else {
        const match = /<script data-page="[^"]*" type="application\/json">([\s\S]*?)<\/script>/.exec(text)
        if (match) {
            try {
                page = JSON.parse(match[1]!)
            } catch {}
        }
    }
    const value = page as Partial<InertiaPage> | undefined
    if (value === undefined || typeof value.component !== 'string' || value.props === undefined || typeof value.url !== 'string') {
        return assert.fail(`${label} is not an Inertia page: there is no page object in it.\n\n${text.slice(0, 1000)}`)
    }
    return value as InertiaPage
}
