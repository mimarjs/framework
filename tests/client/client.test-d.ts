// What pages see: props typed from the handler that renders them (Temporal values as strings, hidden columns and
// methods gone, deferred and optional props possibly missing, the shared props of the application's middleware), form
// types from inputs, and generated routes taking the handler's own parameters. Ported from the routes spike.
import {
    type ClientRoute,
    clientRoute,
    type InputOf,
    type PageProps,
    type PropsOf,
    type RouteTarget,
    type SharedProps,
} from '../../src/client/index.ts'
import { type HttpRequest, json, redirect } from '../../src/http/index.ts'
import { privateChannel } from '../../src/events/index.ts'
import { inertia } from '../../src/inertia/index.ts'
import { belongsTo, column, hasMany, Model, type Paginator } from '../../src/model/index.ts'
import { assertTrue, type Equal } from '../../src/support/index.ts'
import { anyone, input, v } from '../../src/validation/index.ts'

class Author extends Model('client_authors', {
    id: column.id(),
    name: column.string(),
    email: column.string(),
    password: column.password(),
    rememberToken: column.string().nullable().hidden(),
    createdAt: column.timestamp(),
}) {
    initials(): string {
        return this.name.slice(0, 1)
    }
}

class Reply extends Model('client_replies', {
    id: column.id(),
    articleId: column.foreignId(),
    body: column.text(),
    createdAt: column.timestamp(),
}) {}

class Article extends Model('client_articles', {
    id: column.id(),
    authorId: column.foreignId(),
    title: column.string(),
    body: column.text().nullable(),
    publishedAt: column.timestamp().nullable(),
    views: column.bigint().asBigInt(),
}) {
    override relations() {
        return { author: belongsTo(() => Author), replies: hasMany(() => Reply) }
    }

    excerpt(length = 100): string {
        return (this.body ?? '').slice(0, length)
    }
}

// The application's Inertia middleware, as bootstrap/app.ts registers it.
const HandleInertiaRequests = inertia.middleware({
    share: async (_request) => ({
        auth: { user: null as Author | null },
        flash: { status: () => null as string | null },
        appName: 'Mimar',
    }),
})

declare module 'mimarjs' {
    interface Register {
        inertia: typeof HandleInertiaRequests
    }
}

declare const stats: () => Promise<{ views: number; lastViewedAt: Temporal.Instant }>

const articles = {
    async index(_request: HttpRequest) {
        return inertia.render('Articles/Index', { articles: await Article.query().get() })
    },

    async show(request: HttpRequest<{ article: string }>) {
        const article = await (await Article.fromRoute(request, 'article')).load('author', 'replies')
        if (article.publishedAt === null) return redirect('/')
        return inertia.render('Articles/Show', {
            article,
            canEdit: true,
            stats: inertia.defer(stats),
        })
    },

    async store(_request: HttpRequest) {
        return redirect('/articles')
    },

    async reply(request: HttpRequest<{ article: string; reply?: string }>) {
        return json({ article: request.params.article })
    },
}

type AuthorWire = { id: number; name: string; email: string; createdAt: string }

// ── page props from the handler ──────────────────────────────────────────────────────────────────────────────────

assertTrue<
    Equal<
        PageProps<typeof articles.show>,
        {
            errors: Record<string, string>
            auth: { user: AuthorWire | null } // no password, no rememberToken, no initials()
            flash: { status: string | null } // a shared function prop gives its result
            appName: string
            article: {
                id: number
                authorId: number
                title: string
                body: string | null
                publishedAt: string | null // Temporal.Instant → string
                views: string // bigint → string
                author: AuthorWire
                replies: { id: number; articleId: number; body: string; createdAt: string }[]
            }
            canEdit: boolean
            stats?: { views: number; lastViewedAt: string } // deferred → missing on the first render
        }
    >
>()

assertTrue<Equal<PageProps<typeof articles.index>['articles'][number]['title'], string>>()

// A page rendered by two handlers takes the union of their props.
declare const either: PageProps<typeof articles.index | typeof articles.show>
if ('canEdit' in either) either.article.title
else either.articles[0]?.title

// A handler that never renders a page has no page props.
assertTrue<Equal<PropsOf<typeof articles.store>, never>>()
assertTrue<Equal<PageProps<typeof articles.reply>, never>>()

// The shared props, as every page receives them.
assertTrue<Equal<SharedProps, { auth: { user: AuthorWire | null }; flash: { status: string | null }; appName: string }>>()

// A page rendered without props of its own still has the shared props and the errors.
function bare(_request: HttpRequest) {
    return inertia.render('Bare')
}
assertTrue<Equal<keyof PageProps<typeof bare>, 'errors' | keyof SharedProps>>()
assertTrue<Equal<PageProps<typeof bare>['flash'], { status: string | null }>>()

// ── prop kinds ───────────────────────────────────────────────────────────────────────────────────────────────────

declare const page: Paginator<Reply>

async function kinds(_request: HttpRequest) {
    return inertia.render('Kinds', {
        plain: 1,
        lazy: (): string => 'text',
        lazyAsync: async () => Temporal.PlainDate.from('2026-12-05'),
        promise: Promise.resolve(2n),
        optional: inertia.optional(() => [1, 2]),
        optionalOnce: inertia.optional(() => 'kept').once(),
        deferred: inertia.defer(async () => ({ total: 3 })),
        deferredMerge: inertia.defer(() => ['a']).merge(),
        always: inertia.always(() => true),
        merge: inertia.merge(['b']),
        deepMerge: inertia.deepMerge({ list: [1] }),
        once: inertia.once(() => 'once'),
        scroll: inertia.scroll(page),
        scrollDeferred: inertia.scroll(() => page).defer(),
        live: inertia.live(async () => ({ count: 1 })).on('counts.changed', privateChannel('counts')),
        becomesDeferred: () => inertia.defer(() => 'later'),
        nested: { inner: inertia.defer(() => 1), value: (): string => 'v', list: [(): string => 'x'] },
        appName: 42, // a page's own prop wins over a shared prop of the same name
    })
}

type Kinds = PageProps<typeof kinds>
assertTrue<Equal<Kinds['plain'], number>>()
assertTrue<Equal<Kinds['lazy'], string>>()
assertTrue<Equal<Kinds['lazyAsync'], string>>()
assertTrue<Equal<Kinds['promise'], string>>()
assertTrue<Equal<Kinds['optional'], number[] | undefined>>()
assertTrue<Equal<Kinds['optionalOnce'], string | undefined>>()
assertTrue<Equal<Kinds['deferred'], { total: number } | undefined>>()
assertTrue<Equal<Kinds['deferredMerge'], string[] | undefined>>()
assertTrue<Equal<Kinds['always'], boolean>>()
assertTrue<Equal<Kinds['merge'], string[]>>()
assertTrue<Equal<Kinds['deepMerge'], { list: number[] }>>()
assertTrue<Equal<Kinds['once'], string>>()
assertTrue<Equal<Kinds['scroll']['data'][number]['body'], string>>()
assertTrue<Equal<Kinds['scroll']['nextPageUrl'], string | null>>()
assertTrue<Equal<Kinds['scrollDeferred'], Kinds['scroll'] | undefined>>()
assertTrue<Equal<Kinds['live'], { count: number }>>()
assertTrue<Equal<Kinds['becomesDeferred'], string | undefined>>()
assertTrue<Equal<Kinds['nested'], { inner?: number; value: string; list: string[] }>>()
assertTrue<Equal<Kinds['appName'], number>>()
assertTrue<Equal<'optional' | 'deferred' | 'scrollDeferred' extends keyof Kinds ? true : false, true>>()
declare const kindProps: Kinds
// @ts-expect-error — a deferred prop may be missing on the first render
kindProps.deferred.total

// ── forms ────────────────────────────────────────────────────────────────────────────────────────────────────────

const StoreArticle = input({
    title: v.string().required(),
    body: v.string(),
    publishOn: v.date(),
    publishedAt: v.instant().required(),
    tags: v.array(v.string().required()).sometimes(),
    cover: v.file().required(),
    password: v.password().required(),
    meta: v.object({ featured: v.boolean().required() }),
}).authorize(anyone)

assertTrue<
    Equal<
        InputOf<typeof StoreArticle>,
        {
            title: string
            body: string | null
            publishOn: string | null
            publishedAt: string
            tags?: string[] | null
            cover: File
            password: string
            meta: { featured: boolean } | null
        }
    >
>()
// An input that has not said who may send it types a form all the same.
const Search = input({ q: v.string() })
assertTrue<Equal<InputOf<typeof Search>, { q: string | null }>>()

// ── generated routes ─────────────────────────────────────────────────────────────────────────────────────────────

import type * as handlers from './client.test-d.ts'

export const show = articles.show
export const reply = articles.reply
export const index = articles.index

const routes = {
    articles: {
        index: clientRoute<typeof handlers.index, 'get'>('get', '/articles'),
        show: clientRoute<typeof handlers.show, 'get'>('get', '/articles/{article}'),
        reply: clientRoute<typeof handlers.reply, 'get'>('get', '/articles/{article}/replies/{reply?}'),
    },
} as const

assertTrue<Equal<ReturnType<typeof routes.articles.show>, RouteTarget<'get'>>>()
assertTrue<Equal<typeof routes.articles.show.method, 'get'>>()
assertTrue<Equal<typeof routes.articles.show, ClientRoute<typeof articles.show, 'get'>>>()
routes.articles.index()
routes.articles.index.url({}, { page: 2 })
routes.articles.show({ article: 42 })
routes.articles.show.url({ article: { id: 7 } }) // a row from the page's props
routes.articles.reply.url({ article: 1 }) // the optional parameter may be left out
routes.articles.reply.url({ article: 1, reply: 'first' }, { sort: ['new', 'old'] })
// @ts-expect-error — missing parameter
routes.articles.show()
// @ts-expect-error — wrong parameter name
routes.articles.show({ id: 1 })
