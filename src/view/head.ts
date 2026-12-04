// Head metadata: the title, description, canonical URL and Open Graph tags of a page. Set in layers: application
// defaults (`app.head().defaults()` in a provider), per route (`.head()`), and per request (`head.merge()`).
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
    /** `true` for this page's URL without its query string, or the URL itself. */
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

function render(data: HeadData, url: URL | null): Html {
    const title = data.title === undefined ? undefined : (data.titleTemplate ?? '%s').replace('%s', data.title)
    const canonical = data.canonical === true ? (url === null ? undefined : `${url.origin}${url.pathname}`) : data.canonical || undefined
    const og = { title, description: data.description, url: canonical, ...data.og }
    const property = (name: string, content: string | undefined) =>
        content === undefined ? null : html`<meta property="${name}" content="${content}">\n`
    const named = (name: string, content: string | undefined) =>
        content === undefined ? null : html`<meta name="${name}" content="${content}">\n`
    return html`${title === undefined ? null : html`<title>${title}</title>\n`}${named('description', data.description)}${named('robots', data.robots)}${
        canonical === undefined ? null : html`<link rel="canonical" href="${canonical}">\n`
    }${property('og:type', og.type)}${property('og:title', og.title)}${property('og:description', og.description)}${property('og:url', og.url)}${property(
        'og:image',
        og.image,
    )}${property('og:site_name', og.siteName)}${named('twitter:card', data.twitter?.card)}${named('twitter:site', data.twitter?.site)}${named(
        'twitter:creator',
        data.twitter?.creator,
    )}${(data.meta ?? []).map((tag) => ('property' in tag ? property(tag.property, tag.content) : named(tag.name, tag.content)))}`
}

function manager(helper: string): HeadManager {
    return currentApplication(helper).resolve(HeadManager)
}

/** Renders the page's head tags: `<head>${head()}</head>`. */
export const head: {
    (): Html
    /** Adds to this request's head data: `head.merge({ title: post.title, description: post.excerpt })`. */
    merge(data: HeadData): void
    /** The head data this request would render. */
    data(): HeadData
} = Object.assign(
    (): Html => {
        const request = requestSlot.get()
        return render(manager('head()').resolve(request), request?.url ?? null)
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
    },
)
