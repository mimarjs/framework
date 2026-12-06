// Resolves a page's props for one request: which props this response carries (a first visit, an Inertia visit, a partial
// reload), evaluating only those, and the metadata the client needs for the rest (deferred groups, merges, once props,
// infinite scroll, live props). The rules are Laravel's adapter's (inertia-laravel's PropsResolver), prop for prop.
import { MimarError } from '../errors/index.ts'
import { milliseconds } from '../time/index.ts'
import {
    AlwaysProp,
    DeferProp,
    InertiaProp,
    type LiveListener,
    LiveProp,
    type MergeSettings,
    MergeProp,
    type OnceSettings,
    OnceProp,
    OptionalProp,
    type ScrollMetadata,
    ScrollProp,
} from './props.ts'

/** What the request asks for, read from its headers. */
export interface ResolveRequest {
    /** The component being rendered. */
    readonly component: string
    /** The request came from the Inertia client (`X-Inertia`). */
    readonly isInertia: boolean
    /** `X-Inertia-Partial-Component`: a partial reload when it names the component being rendered. */
    readonly partialComponent: string | null
    /** `X-Inertia-Partial-Data`, or null for no filter. */
    readonly only: readonly string[] | null
    /** `X-Inertia-Partial-Except`, or null for no filter. */
    readonly except: readonly string[] | null
    /** `X-Inertia-Reset`: props the client replaces instead of merging. */
    readonly reset: readonly string[]
    /** `X-Inertia-Except-Once-Props`: once props the client already has. */
    readonly exceptOnce: readonly string[]
    /** `X-Inertia-Infinite-Scroll-Merge-Intent: prepend`: the client is loading the previous page. */
    readonly prependScroll: boolean
    /** The time in epoch milliseconds, for once props that expire. */
    readonly now: number
    /** Reports a deferred prop that failed and was rescued. */
    readonly report: (error: unknown, path: string) => void
}

/** The page object's metadata, in the order the client's adapter writes it; empty entries are left out. */
export interface PageMetadata {
    sharedProps?: string[]
    mergeProps?: string[]
    prependProps?: string[]
    deepMergeProps?: string[]
    matchPropsOn?: string[]
    deferredProps?: Record<string, string[]>
    rescuedProps?: string[]
    scrollProps?: Record<string, ScrollMetadata & { reset: boolean }>
    onceProps?: Record<string, { prop: string; expiresAt: number | null }>
    liveProps?: Record<string, { listeners: readonly LiveListener[]; throttle?: number }>
}

type Container = Record<string, unknown> | unknown[]

/** A plain object or an array: the props inside it are resolved too. Class instances (models, paginators) are values. */
function isContainer(value: unknown): value is Container {
    if (Array.isArray(value)) return true
    if (value === null || typeof value !== 'object') return false
    const prototype = Object.getPrototypeOf(value)
    return prototype === Object.prototype || prototype === null
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
    return (
        value !== null &&
        (typeof value === 'object' || typeof value === 'function') &&
        typeof (value as { then?: unknown }).then === 'function'
    )
}

/** The same path, or one inside it. */
function within(path: string, prefixes: readonly string[]): boolean {
    return prefixes.some((prefix) => path === prefix || path.startsWith(`${prefix}.`))
}

/** A path that a requested path is inside of, so the walk must go through it. */
function leadsTo(path: string, requested: readonly string[]): boolean {
    return requested.some((one) => one.startsWith(`${path}.`))
}

function mergeOf(prop: unknown, prependScroll: boolean): MergeSettings | null {
    if (prop instanceof MergeProp || prop instanceof DeferProp) return prop.mergeSettings
    if (prop instanceof ScrollProp) {
        return {
            mode: prependScroll ? 'prepend' : 'append',
            at: [prop.wrapper],
            matchOn: prop.matchOn.map((key) => `${prop.wrapper}.${key}`),
        }
    }
    return null
}

function onceOf(prop: unknown): OnceSettings | null {
    if (prop instanceof OptionalProp || prop instanceof DeferProp || prop instanceof MergeProp) return prop.onceSettings
    if (prop instanceof OnceProp) return prop.onceSettings
    return null
}

/** The scroll metadata of one of Mimar's paginators, read by shape so pagination stays a separate module. */
function paginatorMetadata(value: unknown, path: string, currentCursor: (name: string) => string | null): ScrollMetadata {
    const paginator = value as Record<string, unknown> | null
    if (paginator !== null && typeof paginator === 'object') {
        if (typeof paginator.pageName === 'string' && typeof paginator.currentPage === 'number') {
            const current = paginator.currentPage
            const hasMore =
                typeof paginator.hasMorePages === 'function' ? Boolean(paginator.hasMorePages()) : paginator.nextPageUrl !== null
            return {
                pageName: paginator.pageName,
                previousPage: current > 1 ? current - 1 : null,
                nextPage: hasMore ? current + 1 : null,
                currentPage: current,
            }
        }
        if (typeof paginator.cursorName === 'string' && 'nextCursor' in paginator) {
            const first = typeof paginator.onFirstPage === 'function' ? Boolean(paginator.onFirstPage()) : paginator.prevCursor === null
            return {
                pageName: paginator.cursorName,
                previousPage: (paginator.prevCursor as string | null) ?? null,
                nextPage: (paginator.nextCursor as string | null) ?? null,
                currentPage: first ? 1 : (currentCursor(paginator.cursorName) ?? 1),
            }
        }
    }
    throw new TypeError(
        `inertia.scroll() at \`${path}\` needs a paginator (paginate(), simplePaginate() or cursorPaginate()). For another value, pass { metadata: (value) => ({ pageName, previousPage, nextPage, currentPage }) }.`,
    )
}

export class PropsResolver {
    readonly #request: ResolveRequest
    readonly #partial: boolean
    readonly #currentCursor: (name: string) => string | null
    readonly #merge: string[] = []
    readonly #prepend: string[] = []
    readonly #deepMerge: string[] = []
    readonly #matchOn: string[] = []
    readonly #deferred = new Map<string, string[]>()
    readonly #rescued: string[] = []
    readonly #scroll: Record<string, ScrollMetadata & { reset: boolean }> = {}
    readonly #once: Record<string, { prop: string; expiresAt: number | null }> = {}
    readonly #live: Record<string, { listeners: readonly LiveListener[]; throttle?: number }> = {}

    constructor(request: ResolveRequest, currentCursor: (name: string) => string | null = () => null) {
        this.#request = request
        this.#partial = request.partialComponent === request.component
        this.#currentCursor = currentCursor
    }

    /** The props this response carries, and the page metadata. Page props replace shared ones of the same name. */
    async resolve(
        shared: Readonly<Record<string, unknown>>,
        props: Readonly<Record<string, unknown>>,
    ): Promise<{
        props: Record<string, unknown>
        metadata: PageMetadata
    }> {
        const sharedKeys = [...new Set(Object.keys(shared).map((key) => key.split('.')[0]!))]
        const merged = await unpackDotted({ ...shared, ...props })
        const resolved = (await this.#walk(merged, '', false)) as Record<string, unknown>
        const deferred = Object.fromEntries(this.#deferred)
        const metadata: PageMetadata = {}
        if (sharedKeys.length > 0) metadata.sharedProps = sharedKeys
        if (this.#merge.length > 0) metadata.mergeProps = this.#merge
        if (this.#prepend.length > 0) metadata.prependProps = this.#prepend
        if (this.#deepMerge.length > 0) metadata.deepMergeProps = this.#deepMerge
        if (this.#matchOn.length > 0) metadata.matchPropsOn = this.#matchOn
        if (Object.keys(deferred).length > 0) metadata.deferredProps = deferred
        if (this.#rescued.length > 0) metadata.rescuedProps = this.#rescued
        if (Object.keys(this.#scroll).length > 0) metadata.scrollProps = this.#scroll
        if (Object.keys(this.#once).length > 0) metadata.onceProps = this.#once
        if (Object.keys(this.#live).length > 0) metadata.liveProps = this.#live
        return { props: resolved, metadata }
    }

    async #walk(container: Container, prefix: string, parentResolved: boolean): Promise<Container> {
        const list = Array.isArray(container)
        const result: Container = list ? [] : {}
        for (const [key, original] of Object.entries(container)) {
            const path = prefix === '' ? key : `${prefix}.${key}`
            let prop: unknown = original
            if (!this.#inPartial(prop, path, parentResolved)) continue
            if (!this.#partial && this.#excludeFromFirstLoad(prop, path)) continue
            const first = await this.#value(prop, path)
            if (first.rescued) continue
            let value = first.value
            // A function that returns a prop kind (`() => inertia.defer(…)`) is that prop kind.
            if (value !== prop && value instanceof InertiaProp) {
                prop = value
                if (!this.#partial && this.#excludeFromFirstLoad(prop, path)) continue
                const second = await this.#value(prop, path)
                if (second.rescued) continue
                value = second.value
            }
            this.#collect(prop, path, value, parentResolved)
            const item = isContainer(value) ? await this.#walk(value, path, parentResolved || !isContainer(prop)) : value
            if (Array.isArray(result)) result.push(item)
            else result[key] = item
        }
        return result
    }

    /** Whether a partial reload's only/except lists keep the prop. Always props, and the insides of a resolved function, stay. */
    #inPartial(prop: unknown, path: string, parentResolved: boolean): boolean {
        if (!this.#partial || prop instanceof AlwaysProp || parentResolved) return true
        const { only, except } = this.#request
        if (only !== null && !within(path, only) && !leadsTo(path, only)) return false
        if (except !== null && within(path, except)) return false
        return true
    }

    /** Leaves out what a first load (or a visit that is not a partial reload) does not carry, noting its metadata. */
    #excludeFromFirstLoad(prop: unknown, path: string): boolean {
        if (prop instanceof OptionalProp || prop instanceof DeferProp) {
            if (prop instanceof DeferProp && !this.#alreadyLoaded(prop, path)) this.#defer(prop.group, path)
            this.#collectMerge(prop, path)
            this.#collectOnce(prop, path)
            return true
        }
        if (prop instanceof ScrollProp && prop.deferGroup !== null) {
            this.#defer(prop.deferGroup, path)
            this.#collectMerge(prop, path)
            return true
        }
        if (this.#request.isInertia && this.#alreadyLoaded(prop, path)) {
            this.#collectOnce(prop, path)
            return true
        }
        return false
    }

    #alreadyLoaded(prop: unknown, path: string): boolean {
        const once = onceOf(prop)
        return once !== null && !once.fresh && this.#request.exceptOnce.includes(once.key ?? path)
    }

    #defer(group: string, path: string): void {
        const paths = this.#deferred.get(group)
        if (paths === undefined) this.#deferred.set(group, [path])
        else paths.push(path)
    }

    async #value(prop: unknown, path: string): Promise<{ value: unknown; rescued: boolean }> {
        try {
            return { value: await evaluate(prop), rescued: false }
        } catch (error) {
            if (!(prop instanceof DeferProp && prop.rescue)) throw error
            this.#request.report(error, path)
            this.#rescued.push(path)
            return { value: undefined, rescued: true }
        }
    }

    #collect(prop: unknown, path: string, value: unknown, parentResolved: boolean): void {
        this.#collectMerge(prop, path)
        if (prop instanceof ScrollProp) {
            const metadata = prop.metadata === null ? paginatorMetadata(value, path, this.#currentCursor) : prop.metadata(value)
            this.#scroll[path] = { ...metadata, reset: this.#request.reset.includes(path) }
        }
        this.#collectOnce(prop, path)
        if (prop instanceof LiveProp) this.#collectLive(prop, path, parentResolved)
    }

    /**
     * A live prop's listeners go with every response that carries it, so a partial reload keeps them up to date; in a
     * partial reload, with the props it asked for, or inside one whose function ran.
     */
    #collectLive(prop: LiveProp<unknown>, path: string, parentResolved: boolean): void {
        if (prop.listeners.length === 0) {
            throw new MimarError(
                'E_INVALID_LIVE_PROP',
                `inertia.live() at \`${path}\` listens for no event, so nothing would refresh it. Name one: inertia.live(() => …).on(OrderShipped, { orderId }).`,
            )
        }
        if (this.#partial && !parentResolved && !this.#inPartialMetadata(path)) return
        this.#live[path] =
            prop.throttleMilliseconds === null
                ? { listeners: prop.listeners }
                : { listeners: prop.listeners, throttle: prop.throttleMilliseconds }
    }

    /** In a partial reload, metadata goes only with the props it asked for (no ancestor rule) and not the ones it left out. */
    #inPartialMetadata(path: string): boolean {
        const { only, except } = this.#request
        return (only === null || within(path, only)) && !(except !== null && within(path, except))
    }

    #collectMerge(prop: unknown, path: string): void {
        const merge = mergeOf(prop, this.#request.prependScroll)
        if (merge === null) return
        // A reset prop is replaced, so none of its merge metadata goes, matchOn included.
        if (this.#request.reset.includes(path)) return
        if (this.#partial && !this.#inPartialMetadata(path)) return
        if (merge.mode === 'deep') this.#deepMerge.push(path)
        else if (merge.at.length === 0) (merge.mode === 'append' ? this.#merge : this.#prepend).push(path)
        else for (const at of merge.at) (merge.mode === 'append' ? this.#merge : this.#prepend).push(`${path}.${at}`)
        for (const key of merge.matchOn) this.#matchOn.push(`${path}.${key}`)
    }

    #collectOnce(prop: unknown, path: string): void {
        const once = onceOf(prop)
        if (once === null) return
        if (this.#partial && !this.#inPartialMetadata(path)) return
        // Whole seconds, as the Laravel adapter sends them.
        const expiresAt = once.ttl === null ? null : Math.floor(this.#request.now / 1000) * 1000 + milliseconds(once.ttl)
        this.#once[once.key ?? path] = { prop: path, expiresAt }
    }
}

/** A prop's value: functions are called, promises awaited, and a prop kind gives what it holds. */
async function evaluate(prop: unknown): Promise<unknown> {
    if (prop instanceof AlwaysProp || prop instanceof MergeProp || prop instanceof ScrollProp || prop instanceof LiveProp) {
        return run(prop.value)
    }
    if (prop instanceof OptionalProp || prop instanceof DeferProp || prop instanceof OnceProp) return prop.load()
    return run(prop)
}

async function run(value: unknown): Promise<unknown> {
    if (typeof value === 'function') return await (value as () => unknown)()
    if (isThenable(value)) return await value
    return value
}

/**
 * Expands top-level dotted keys into the nested props they name (`'auth.user.can': …` goes inside `auth.user`), walking
 * through functions on the way, which are called. Nested dotted keys stay as they are. Never changes the objects given.
 */
async function unpackDotted(props: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (!Object.keys(props).some((key) => key.includes('.'))) return props
    const result: Record<string, unknown> = { ...props }
    for (const key of Object.keys(props)) {
        if (!key.includes('.')) continue
        const value = result[key]
        delete result[key]
        const segments = key.split('.')
        let target = result
        for (const segment of segments.slice(0, -1)) {
            let current = target[segment]
            if (typeof current === 'function') current = await (current as () => unknown)()
            const copy: Record<string, unknown> = isContainer(current) && !Array.isArray(current) ? { ...current } : {}
            target[segment] = copy
            target = copy
        }
        target[segments.at(-1)!] = value
    }
    return result
}
