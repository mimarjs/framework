// Head metadata: the title, description, canonical URL and Open Graph tags of a page. Set in layers: application
// defaults (`app.head().defaults()` in a provider), per route (`.head()`), and per request (`head.merge()`).
import { ConfigRepository } from '../config/index.ts'
import { MimarError } from '../errors/index.ts'
import { requestSlot } from '../http/index.ts'
import { currentApplication } from '../scope/index.ts'
import { type Html, html } from './html.ts'

export interface OpenGraph {
    type?: string
    title?: string
    description?: string
    image?: string
    url?: string
    siteName?: string
}

export interface HeadData {
    title?: string
    /** How the title is shown, `%s` standing for it: `'%s · Acme'`. */
    titleTemplate?: string
    description?: string
    /** `true` for this page's URL on APP_URL (its origin and the page's path, without the query string), or the URL itself. */
    canonical?: boolean | string
    robots?: string
    og?: OpenGraph
    twitter?: { card?: 'summary' | 'summary_large_image'; site?: string; creator?: string }
    /** Other meta tags. */
    meta?: readonly ({ name: string; content: string } | { property: string; content: string })[]
}

function combine(base: HeadData, next: HeadData): HeadData {
    return {
        ...base,
        ...next,
        og: { ...base.og, ...next.og },
        twitter: { ...base.twitter, ...next.twitter },
        meta: [...(base.meta ?? []), ...(next.meta ?? [])],
    }
}

/** Holds the defaults and each request's additions. One per application. */
export class HeadManager {
    #defaults: HeadData = {}
    readonly #requests = new WeakMap<object, HeadData>()

    /** Application-wide defaults (a provider calls this through `app.head().defaults()`). */
    defaults(data: HeadData): void {
        this.#defaults = combine(this.#defaults, data)
    }

    merge(request: object, data: HeadData): void {
        this.#requests.set(request, combine(this.#requests.get(request) ?? {}, data))
    }

    /** The head data for a request: defaults, then the route's, then the request's own. */
    resolve(request: { route: { meta: Readonly<Record<string, unknown>> } | null; url: URL } | undefined): HeadData {
        let data = this.#defaults
        const route = request?.route?.meta.head as HeadData | undefined
        if (route !== undefined) data = combine(data, route)
        const own = request === undefined ? undefined : this.#requests.get(request)
        if (own !== undefined) data = combine(data, own)
        return data
    }
}

/** A head tag and what it sets: `title`, `name:description`, `property:og:title` or `link:canonical`. */
interface Tag {
    readonly key: string
    readonly html: Html
}

/** The page being rendered: its URL, and the application's (APP_URL), which canonical URLs are built on. */
interface Page {
    readonly url: URL
    readonly appUrl: string
}

/**
 * APP_URL's origin, which a canonical URL starts with. Its path is not kept, as in every absolute URL the framework
 * builds on APP_URL (route URLs and the links in mail).
 */
function appOrigin(appUrl: string): string {
    const url = URL.parse(appUrl)
    if (url === null || (url.protocol !== 'http:' && url.protocol !== 'https:')) {
        throw new MimarError(
            'E_INVALID_APP_URL',
            `canonical: true builds the page's URL on APP_URL, which must be an http or https URL such as https://example.com, not "${appUrl}".`,
        )
    }
    return url.origin
}

function tags(data: HeadData, page: Page | null): Tag[] {
    // A function, so `$&` and `$'` in a title are text rather than replacement patterns.
    const title = data.title === undefined ? undefined : (data.titleTemplate ?? '%s').replace('%s', () => data.title!)
    // On APP_URL, never on the request's own host: a request can name any Host.
    const canonical =
        data.canonical === true
            ? page === null
                ? undefined
                : `${appOrigin(page.appUrl)}${page.url.pathname}`
            : data.canonical || undefined
    const og = { title, description: data.description, url: canonical, ...data.og }
    const list: Tag[] = []
    const property = (name: string, content: string | undefined) => {
        if (content !== undefined) list.push({ key: `property:${name}`, html: html`<meta property="${name}" content="${content}">\n` })
    }
    const named = (name: string, content: string | undefined) => {
        if (content !== undefined) list.push({ key: `name:${name}`, html: html`<meta name="${name}" content="${content}">\n` })
    }
    if (title !== undefined) list.push({ key: 'title', html: html`<title>${title}</title>\n` })
    named('description', data.description)
    named('robots', data.robots)
    if (canonical !== undefined) list.push({ key: 'link:canonical', html: html`<link rel="canonical" href="${canonical}">\n` })
    property('og:type', og.type)
    property('og:title', og.title)
    property('og:description', og.description)
    property('og:url', og.url)
    property('og:image', og.image)
    property('og:site_name', og.siteName)
    named('twitter:card', data.twitter?.card)
    named('twitter:site', data.twitter?.site)
    named('twitter:creator', data.twitter?.creator)
    for (const tag of data.meta ?? []) {
        if ('property' in tag) property(tag.property, tag.content)
        else named(tag.name, tag.content)
    }
    return list
}

/** What each tag of `markup` sets, by the keys `tags()` gives. */
function keysOf(markup: string): Set<string> {
    const keys = new Set<string>()
    for (const [tag] of markup.matchAll(/<(?:title|meta|link)\b[^>]*>/gi)) {
        const attribute = (name: string) => new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i').exec(tag)
        const value = (match: RegExpExecArray | null) => (match === null ? undefined : (match[1] ?? match[2] ?? '').toLowerCase())
        const element = /^<(\w+)/.exec(tag)![1]!.toLowerCase()
        if (element === 'title') keys.add('title')
        else if (element === 'link' && value(attribute('rel')) === 'canonical') keys.add('link:canonical')
        else if (element === 'meta') {
            const name = value(attribute('name'))
            const property = value(attribute('property'))
            if (name !== undefined) keys.add(`name:${name}`)
            if (property !== undefined) keys.add(`property:${property}`)
        }
    }
    return keys
}

function render(data: HeadData, page: Page | null, without: ReadonlySet<string> = new Set()): Html {
    return html`${tags(data, page)
        .filter((tag) => !without.has(tag.key.toLowerCase()))
        .map((tag) => tag.html)}`
}

function manager(helper: string): HeadManager {
    return currentApplication(helper).resolve(HeadManager)
}

/** The page of the current request, if any. */
function page(helper: string, request: { url: URL } | undefined): Page | null {
    if (request === undefined) return null
    return { url: request.url, appUrl: currentApplication(helper).resolve(ConfigRepository).framework.app.url }
}

/** Renders the page's head tags: `<head>${head()}</head>`. */
export const head: {
    (): Html
    /** Adds to this request's head data: `head.merge({ title: post.title, description: post.excerpt })`. */
    merge(data: HeadData): void
    /** The head data this request would render. */
    data(): HeadData
    /**
     * The head tags followed by `markup`, such as the tags of a page rendered on the server. A title, a meta tag of the
     * same name or property, or a canonical link in `markup` replaces the one `head()` would render.
     */
    with(markup: Html): Html
} = Object.assign(
    (): Html => {
        const request = requestSlot.get()
        return render(manager('head()').resolve(request), page('head()', request))
    },
    {
        merge(data: HeadData): void {
            const request = requestSlot.get()
            if (request === undefined)
                throw new MimarError(
                    'E_HEAD_OUTSIDE_REQUEST',
                    "head.merge() sets a page's head, so it works only while handling a request.",
                )
            manager('head.merge()').merge(request, data)
        },
        data: (): HeadData => manager('head.data()').resolve(requestSlot.get()),
        with(markup: Html): Html {
            const request = requestSlot.get()
            return html`${render(manager('head.with()').resolve(request), page('head.with()', request), keysOf(markup.toString()))}${markup}`
        },
    },
)
