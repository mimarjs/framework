// Which props a response carries, and the page metadata for the rest: partial reloads, and the optional, always,
// deferred, merge, once, scroll and live prop kinds, at the top level and nested.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { HttpError } from 'mimarjs'
import { channel, presenceChannel, privateChannel } from 'mimarjs/broadcast'
import { defineEvent } from 'mimarjs/events'
import { json } from 'mimarjs/http'
import { inertia } from 'mimarjs/inertia'
import { LogManager } from 'mimarjs/log'
import { CursorPaginator, Paginator, SimplePaginator } from 'mimarjs/model'
import type { RouteFile } from 'mimarjs/routing'
import { inertiaApp, partial, visit } from './app.ts'

/** An application with one page at `/`, whose props `props()` makes on each request. */
async function page(props: () => Record<string, unknown>, options: Parameters<typeof inertiaApp>[1] = {}) {
    const routes: RouteFile = (route) => {
        route.get('/', () => inertia.render('Home', props()))
    }
    return inertiaApp(routes, options)
}

/** Counts its calls: `calls.foo` after `counted('foo', value)` ran. */
function counter() {
    const calls: Record<string, number> = {}
    const counted =
        <T>(name: string, value: T) =>
        () => {
            calls[name] = (calls[name] ?? 0) + 1
            return value
        }
    return { calls, counted }
}

const ada = { id: 1, name: 'Ada' }

const people = (currentPage: number) => new Paginator({ data: [{ id: currentPage }], total: 30, perPage: 10, currentPage, path: '/' })

describe('partial reloads', () => {
    test('only sends the props it names and the always props; the others are not evaluated', async () => {
        const { calls, counted } = counter()
        const app = await page(() => ({
            users: counted('users', ['Ada']),
            roles: counted('roles', ['admin']),
            stamp: inertia.always('now'),
        }))
        const response = await app.get('/', { headers: partial('Home', { only: ['users'] }) })
        assert.deepStrictEqual(response.inertiaPage().props, { errors: {}, users: ['Ada'], stamp: 'now' })
        assert.deepStrictEqual(calls, { users: 1 })
    })

    test('except sends every prop but those it names', async () => {
        const { calls, counted } = counter()
        const app = await page(() => ({ users: counted('users', ['Ada']), roles: counted('roles', ['admin']) }))
        const response = await app.get('/', { headers: partial('Home', { except: ['users'] }) })
        assert.deepStrictEqual(response.inertiaPage().props, { errors: {}, roles: ['admin'] })
        assert.deepStrictEqual(calls, { roles: 1 })
    })

    test('a partial reload of another component is a full visit', async () => {
        const app = await page(() => ({ users: ['Ada'], roles: ['admin'] }))
        ;(await app.get('/', { headers: partial('Dashboard', { only: ['users'] }) })).assertInertia('Home', (page) =>
            page.hasAll('users', 'roles'),
        )
    })

    test('only reaches into nested props, and except removes a path inside a prop it keeps', async () => {
        const app = await page(() => ({
            auth: { user: ada, token: 'secret', refreshToken: inertia.optional(() => 'fresh') },
            other: 'shared',
        }))
        const only = await app.get('/', { headers: partial('Home', { only: ['auth.user', 'auth.refreshToken'] }) })
        assert.deepStrictEqual(only.inertiaPage().props, { errors: {}, auth: { user: ada, refreshToken: 'fresh' } })
        const except = await app.get('/', { headers: partial('Home', { only: ['auth'], except: ['auth.user'] }) })
        assert.deepStrictEqual(except.inertiaPage().props, { errors: {}, auth: { token: 'secret', refreshToken: 'fresh' } })
    })

    test('everything a function returns is sent when the function is, even on a reload of a path inside it', async () => {
        const app = await page(() => ({ auth: () => ({ user: ada, token: 'secret' }), other: 'left out' }))
        ;(await app.get('/', { headers: partial('Home', { only: ['auth.user'] }) })).assertInertia('Home', (page) =>
            page.where('auth', { user: ada, token: 'secret' }).missing('other'),
        )
    })

    test('props inside lists are filtered by their index', async () => {
        const app = await page(() => ({ items: [{ name: 'a', detail: inertia.optional(() => 'A') }, { name: 'b' }] }))
        ;(await app.get('/', { headers: visit() })).assertInertia('Home', (page) => page.where('items', [{ name: 'a' }, { name: 'b' }]))
        ;(await app.get('/', { headers: partial('Home', { only: ['items.0.detail'] }) })).assertInertia('Home', (page) =>
            page.where('items', [{ detail: 'A' }]),
        )
    })
})

describe('optional props', () => {
    test('are left out of every visit but a partial reload that names them, and are not evaluated until then', async () => {
        const { calls, counted } = counter()
        const app = await page(() => ({ users: ['Ada'], roles: inertia.optional(counted('roles', ['admin'])) }))
        ;(await app.get('/')).assertInertia('Home', (page) => page.missing('roles'))
        ;(await app.get('/', { headers: visit() })).assertInertia('Home', (page) => page.missing('roles'))
        assert.deepStrictEqual(calls, {})
        ;(await app.get('/', { headers: partial('Home', { only: ['roles'] }) })).assertInertia('Home', (page) =>
            page.where('roles', ['admin']).missing('users'),
        )
    })

    test('are left out when a function returns one, or holds one in what it returns', async () => {
        const app = await page(() => ({
            returned: () => inertia.optional(() => 'r'),
            holder: () => ({ kept: 1, inside: inertia.optional(() => 'i') }),
        }))
        ;(await app.get('/', { headers: visit() })).assertInertia('Home', (page) => page.missing('returned').where('holder', { kept: 1 }))
        ;(await app.get('/', { headers: partial('Home', { only: ['returned', 'holder.inside'] }) })).assertInertia('Home', (page) =>
            page.where('returned', 'r').where('holder', { kept: 1, inside: 'i' }),
        )
    })

    test('a dotted key makes a nested optional prop', async () => {
        const app = await page(() => ({ auth: { user: ada }, 'auth.permissions': inertia.optional(() => ['edit']) }))
        ;(await app.get('/', { headers: visit() })).assertInertia('Home', (page) => page.where('auth', { user: ada }))
        ;(await app.get('/', { headers: partial('Home', { only: ['auth.permissions'] }) })).assertInertia('Home', (page) =>
            page.where('auth', { permissions: ['edit'] }),
        )
    })
})

describe('always props', () => {
    test('are sent on a partial reload that names other props, at the top level and beside a named path', async () => {
        const app = await page(() => ({
            flashCount: inertia.always(() => 2),
            auth: { user: ada, csrf: inertia.always('token'), other: 'x' },
            users: ['Ada'],
        }))
        ;(await app.get('/', { headers: partial('Home', { only: ['auth.user'] }) })).assertInertia('Home', (page) =>
            page.where('flashCount', 2).where('auth', { user: ada, csrf: 'token' }).missing('users'),
        )
    })
})

describe('deferred props', () => {
    test('are left out of the first visit and listed by group, without being evaluated', async () => {
        const { calls, counted } = counter()
        const app = await page(() => ({
            users: ['Ada'],
            foo: inertia.defer(counted('foo', 1)),
            bar: inertia.defer(counted('bar', 2)),
            baz: inertia.defer(counted('baz', 3), { group: 'custom' }),
        }))
        for (const headers of [{}, visit()]) {
            const response = await app.get('/', { headers })
            response.assertInertia('Home', (page) =>
                page.missingAll('foo', 'bar', 'baz').deferred('default', ['foo', 'bar']).deferred('custom', ['baz']),
            )
        }
        assert.deepStrictEqual(calls, {})
    })

    test('are loaded by a partial reload of their group, whose response lists no deferred props', async () => {
        const app = await page(() => ({ users: ['Ada'], foo: inertia.defer(() => 1), baz: inertia.defer(() => 3, { group: 'custom' }) }))
        const response = await app.get('/', { headers: partial('Home', { only: ['foo'] }) })
        assert.deepStrictEqual(response.inertiaPage().props, { errors: {}, foo: 1 })
        assert.equal(response.inertiaPage().deferredProps, undefined)
    })

    test('nested ones are listed by their path, at any depth and inside what a function returns', async () => {
        const { calls, counted } = counter()
        const app = await page(() => ({
            foo: inertia.defer(() => 'top'),
            auth: { user: ada, notifications: inertia.defer(counted('notifications', [1]), { group: 'alerts' }) },
            nested: { a: 'a', b: { c: inertia.defer(counted('c', 'deep')) } },
            computed: () => ({ x: 1, y: inertia.defer(counted('y', 'later')) }),
            returned: () => inertia.defer(counted('returned', 'r'), { group: 'alerts' }),
        }))
        ;(await app.get('/', { headers: visit() })).assertInertia('Home', (page) =>
            page
                .deferred('default', ['foo', 'nested.b.c', 'computed.y'])
                .deferred('alerts', ['auth.notifications', 'returned'])
                .where('auth', { user: ada })
                .where('nested', { a: 'a', b: {} })
                .where('computed', { x: 1 })
                .missing('returned'),
        )
        assert.deepStrictEqual(calls, {})
        const loaded = await app.get('/', { headers: partial('Home', { only: ['foo', 'nested.b.c'] }) })
        assert.deepStrictEqual(loaded.inertiaPage().props, { errors: {}, foo: 'top', nested: { b: { c: 'deep' } } })
        // What a function returns is sent whole once the function runs, as in Laravel's adapter.
        const inside = await app.get('/', { headers: partial('Home', { only: ['computed.y'] }) })
        assert.deepStrictEqual(inside.inertiaPage().props, { errors: {}, computed: { x: 1, y: 'later' } })
    })

    test('a rescued one that fails is left out and listed in rescuedProps; one without rescue fails the response', async () => {
        const failing = () => {
            throw new Error('the stats service is down')
        }
        const app = await page(() => ({ stats: inertia.defer(failing, { rescue: true }), graph: inertia.defer(failing) }))
        app.resolve(LogManager).fake()
        const rescued = await app.get('/', { headers: partial('Home', { only: ['stats'] }) })
        rescued.assertOk()
        assert.deepStrictEqual(rescued.inertiaPage().props, { errors: {} })
        assert.deepStrictEqual(rescued.inertiaPage().rescuedProps, ['stats'])
        ;(await app.get('/', { headers: partial('Home', { only: ['graph'] }) })).assertServerError()
    })
})

describe('merge props', () => {
    test('append and prepend at the root: mergeProps comes before prependProps', async () => {
        const app = await page(() => ({ foo: inertia.prepend([1]), bar: inertia.merge([2]) }))
        const response = await app.get('/', { headers: visit() })
        response.assertInertia('Home', (page) => page.where('foo', [1]).where('bar', [2]))
        const keys = Object.keys(response.inertiaPage())
        assert.ok(keys.indexOf('mergeProps') < keys.indexOf('prependProps'))
        assert.deepStrictEqual(response.inertiaPage().mergeProps, ['bar'])
        assert.deepStrictEqual(response.inertiaPage().prependProps, ['foo'])
        assert.equal(response.inertiaPage().matchPropsOn, undefined)
    })

    test('at nested paths, with the key that identifies the items at each', async () => {
        const app = await page(() => ({
            foo: inertia.merge({ data: [{ id: 1 }] }, { at: 'data', matchOn: 'id' }),
            bar: inertia.prepend({ data: { items: [] } }, { at: { 'data.items': 'uuid' } }),
            baz: inertia.merge({ posts: [], tags: [] }, { at: { posts: 'id', tags: 'slug' } }),
            plain: inertia.merge({ data: [] }, { at: ['data'] }),
        }))
        const response = await app.get('/', { headers: visit() })
        assert.deepStrictEqual(response.inertiaPage().mergeProps, ['foo.data', 'baz.posts', 'baz.tags', 'plain.data'])
        assert.deepStrictEqual(response.inertiaPage().prependProps, ['bar.data.items'])
        assert.deepStrictEqual(response.inertiaPage().matchPropsOn, ['foo.data.id', 'bar.data.items.uuid', 'baz.posts.id', 'baz.tags.slug'])
    })

    test('deep merges, with paths in the prop to match items on', async () => {
        const app = await page(() => ({
            foo: inertia.deepMerge({ data: [] }, { matchOn: 'data.id' }),
            bar: inertia.deepMerge({ teams: [], companies: [] }, { matchOn: ['teams.uuid', 'companies.otherId'] }),
            list: inertia.merge([{ key: 1 }], { matchOn: 'key' }),
        }))
        const response = await app.get('/', { headers: visit() })
        assert.deepStrictEqual(response.inertiaPage().deepMergeProps, ['foo', 'bar'])
        assert.deepStrictEqual(response.inertiaPage().mergeProps, ['list'])
        assert.deepStrictEqual(response.inertiaPage().matchPropsOn, ['foo.data.id', 'bar.teams.uuid', 'bar.companies.otherId', 'list.key'])
    })

    test('a deferred merge prop is listed as deferred and merged on the first visit, and merged when it loads', async () => {
        const app = await page(() => ({
            foo: inertia.defer(() => [1]).merge(),
            bar: inertia.defer(() => ({ a: 1 })).deepMerge({ matchOn: 'a' }),
            baz: inertia.defer(() => ({ data: [] }), { group: 'later' }).prepend({ at: 'data' }),
        }))
        const first = (await app.get('/', { headers: visit() })).inertiaPage()
        assert.deepStrictEqual(first.mergeProps, ['foo'])
        assert.deepStrictEqual(first.deepMergeProps, ['bar'])
        assert.deepStrictEqual(first.prependProps, ['baz.data'])
        assert.deepStrictEqual(first.matchPropsOn, ['bar.a'])
        assert.deepStrictEqual(first.deferredProps, { default: ['foo', 'bar'], later: ['baz'] })
        const loaded = (await app.get('/', { headers: partial('Home', { only: ['foo'] }) })).inertiaPage()
        assert.deepStrictEqual(loaded.props, { errors: {}, foo: [1] })
        assert.deepStrictEqual(loaded.mergeProps, ['foo'])
        assert.equal(loaded.deepMergeProps, undefined)
    })

    test('a partial reload lists only the merge props it carries', async () => {
        const app = await page(() => ({ user: ada, foo: inertia.merge([1]), bar: inertia.merge([2]) }))
        const only = (await app.get('/', { headers: partial('Home', { only: ['user'] }) })).inertiaPage()
        assert.equal(only.mergeProps, undefined)
        const except = (await app.get('/', { headers: partial('Home', { except: ['foo'] }) })).inertiaPage()
        assert.deepStrictEqual(except.mergeProps, ['bar'])
    })

    test('X-Inertia-Reset sends a prop to replace what the client has: no merge metadata, nor its keys to match on', async () => {
        const app = await page(() => ({ foo: inertia.merge({ data: [1] }, { at: 'data', matchOn: 'id' }), bar: inertia.merge([2]) }))
        const response = await app.get('/', { headers: partial('Home', { only: ['bar'], reset: ['foo'] }) })
        response.assertInertia('Home', (page) => page.where('foo', { data: [1] }).where('bar', [2]))
        assert.deepStrictEqual(response.inertiaPage().mergeProps, ['bar'])
        assert.equal(response.inertiaPage().matchPropsOn, undefined)
    })

    test('nested ones are listed by their full path, also when a function returns one', async () => {
        const app = await page(() => ({
            dashboard: { feed: inertia.merge([1]), stats: { history: inertia.deepMerge({}) } },
            posts: () => inertia.merge([2], { matchOn: 'id' }),
        }))
        const response = await app.get('/', { headers: visit() })
        assert.deepStrictEqual(response.inertiaPage().mergeProps, ['dashboard.feed', 'posts'])
        assert.deepStrictEqual(response.inertiaPage().deepMergeProps, ['dashboard.stats.history'])
        assert.deepStrictEqual(response.inertiaPage().matchPropsOn, ['posts.id'])
        const parent = (await app.get('/', { headers: partial('Home', { only: ['dashboard'] }) })).inertiaPage()
        assert.deepStrictEqual(parent.mergeProps, ['dashboard.feed'])
        const excepted = (await app.get('/', { headers: partial('Home', { except: ['dashboard.feed'] }) })).inertiaPage()
        assert.deepStrictEqual(excepted.mergeProps, ['posts'])
    })
})

describe('once props', () => {
    test('are sent on the first visit and listed in onceProps, kept for the whole visit by default', async () => {
        const app = await page(() => ({ settings: inertia.once(() => ({ theme: 'dark' })) }))
        const first = (await app.get('/')).inertiaPage()
        assert.deepStrictEqual(first.props.settings, { theme: 'dark' })
        assert.deepStrictEqual(first.onceProps, { settings: { prop: 'settings', expiresAt: null } })
    })

    test('with a key and a ttl, onceProps lists the key and when the client lets it go, in whole seconds', async () => {
        const app = await page(() => ({ settings: inertia.once(() => 1, { key: 'app-settings', ttl: '1 minute' }) }))
        app.freezeTime(Temporal.Instant.from('2026-12-05T10:00:00.750Z'))
        const first = (await app.get('/', { headers: visit() })).inertiaPage()
        assert.deepStrictEqual(first.onceProps, {
            'app-settings': { prop: 'settings', expiresAt: Temporal.Instant.from('2026-12-05T10:01:00Z').epochMilliseconds },
        })
    })

    test('are left out of an Inertia visit when the client has them, and still listed', async () => {
        const { calls, counted } = counter()
        const app = await page(() => ({ foo: inertia.once(counted('foo', 1)), bar: inertia.once(() => 2, { key: 'shared-bar' }) }))
        const has = { ...visit(), 'x-inertia-except-once-props': 'foo,shared-bar' }
        const response = await app.get('/', { headers: has })
        assert.deepStrictEqual(response.inertiaPage().props, { errors: {} })
        assert.deepStrictEqual(response.inertiaPage().onceProps, {
            foo: { prop: 'foo', expiresAt: null },
            'shared-bar': { prop: 'bar', expiresAt: null },
        })
        assert.deepStrictEqual(calls, {})
        ;(await app.get('/', { headers: { ...visit(), 'x-inertia-except-once-props': 'baz' } })).assertInertia('Home', (page) =>
            page.where('foo', 1).where('bar', 2),
        )
        ;(await app.get('/', { headers: { 'x-inertia-except-once-props': 'foo' } })).assertInertia('Home', (page) => page.where('foo', 1))
    })

    test('a partial reload sends one it names even when the client has it, and leaves out one it excepts', async () => {
        const app = await page(() => ({ foo: inertia.once(() => 1), baz: inertia.once(() => 3) }))
        const has = { 'x-inertia-except-once-props': 'foo,baz' }
        const only = (await app.get('/', { headers: { ...partial('Home', { only: ['foo'] }), ...has } })).inertiaPage()
        assert.deepStrictEqual(only.props, { errors: {}, foo: 1 })
        assert.deepStrictEqual(only.onceProps, { foo: { prop: 'foo', expiresAt: null } })
        const except = (await app.get('/', { headers: { ...partial('Home', { except: ['foo'] }), ...has } })).inertiaPage()
        assert.deepStrictEqual(except.props, { errors: {}, baz: 3 })
        assert.deepStrictEqual(except.onceProps, { baz: { prop: 'baz', expiresAt: null } })
    })

    test('a fresh one is sent even when the client has it', async () => {
        const app = await page(() => ({ foo: inertia.once(() => 1, { fresh: true }), baz: inertia.once(() => 3) }))
        const response = await app.get('/', { headers: { ...visit(), 'x-inertia-except-once-props': 'foo,baz' } })
        assert.deepStrictEqual(response.inertiaPage().props, { errors: {}, foo: 1 })
        assert.deepStrictEqual(Object.keys(response.inertiaPage().onceProps ?? {}), ['foo', 'baz'])
    })

    test('a deferred one the client has is neither sent nor deferred, until a partial reload names it', async () => {
        const app = await page(() => ({ foo: inertia.defer(() => 1).once() }))
        const has = { 'x-inertia-except-once-props': 'foo' }
        const first = (await app.get('/', { headers: { ...visit(), ...has } })).inertiaPage()
        assert.equal(first.deferredProps, undefined)
        assert.deepStrictEqual(first.onceProps, { foo: { prop: 'foo', expiresAt: null } })
        const loaded = (await app.get('/', { headers: { ...partial('Home', { only: ['foo'] }), ...has } })).inertiaPage()
        assert.deepStrictEqual(loaded.props, { errors: {}, foo: 1 })
        assert.equal(loaded.deferredProps, undefined)
        ;(await app.get('/', { headers: visit() })).assertInertia('Home', (page) => page.deferred('default', ['foo']))
    })

    test('optional, merge and nested props can be once, and so can shared ones', async () => {
        const app = await page(
            () => ({
                optional: inertia.optional(() => 1).once({ key: 'opt' }),
                merged: inertia.merge([1]).once(),
                config: { locale: inertia.once(() => 'en', { key: 'app-locale' }) },
            }),
            { inertia: { share: () => ({ settings: inertia.once(() => ({ theme: 'dark' })) }) } },
        )
        const first = (await app.get('/', { headers: visit() })).inertiaPage()
        assert.deepStrictEqual(first.onceProps, {
            settings: { prop: 'settings', expiresAt: null },
            opt: { prop: 'optional', expiresAt: null },
            merged: { prop: 'merged', expiresAt: null },
            'app-locale': { prop: 'config.locale', expiresAt: null },
        })
        assert.deepStrictEqual(first.sharedProps, ['errors', 'settings'])
        const again = await app.get('/', { headers: { ...visit(), 'x-inertia-except-once-props': 'settings,app-locale' } })
        again.assertInertia('Home', (page) => page.missing('settings').where('config', {}).has('merged'))
        assert.deepStrictEqual(again.inertiaPage().sharedProps, ['errors', 'settings'])
    })
})

describe('scroll props', () => {
    test('a paginator’s page goes in scrollProps, and its items are appended at data', async () => {
        const app = await page(() => ({ users: inertia.scroll(people(1)) }))
        const response = (await app.get('/', { headers: visit() })).inertiaPage()
        assert.deepStrictEqual(response.scrollProps, {
            users: { pageName: 'page', previousPage: null, nextPage: 2, currentPage: 1, reset: false },
        })
        assert.deepStrictEqual(response.mergeProps, ['users.data'])
        assert.deepStrictEqual((response.props.users as { data: unknown }).data, [{ id: 1 }])
    })

    test('the previous page, asked for with the prepend merge intent, is prepended', async () => {
        const app = await page(() => ({ users: inertia.scroll(people(2), { matchOn: 'id' }) }))
        const headers = { ...partial('Home', { only: ['users'] }), 'x-inertia-infinite-scroll-merge-intent': 'prepend' }
        const response = (await app.get('/?page=1', { headers })).inertiaPage()
        assert.deepStrictEqual(response.prependProps, ['users.data'])
        assert.equal(response.mergeProps, undefined)
        assert.deepStrictEqual(response.matchPropsOn, ['users.data.id'])
        assert.deepStrictEqual(response.scrollProps?.users, {
            pageName: 'page',
            previousPage: 1,
            nextPage: 3,
            currentPage: 2,
            reset: false,
        })
        const append = (await app.get('/', { headers: { ...headers, 'x-inertia-infinite-scroll-merge-intent': 'append' } })).inertiaPage()
        assert.deepStrictEqual(append.mergeProps, ['users.data'])
    })

    test('X-Inertia-Reset marks the list reset and sends it to replace what the client has', async () => {
        const app = await page(() => ({ users: inertia.scroll(people(1)) }))
        const response = (await app.get('/', { headers: { ...visit(), 'x-inertia-reset': 'users' } })).inertiaPage()
        assert.equal(response.scrollProps?.users?.reset, true)
        assert.equal(response.mergeProps, undefined)
    })

    test('simple and cursor paginators give their pages too', async () => {
        const app = await inertiaApp((route) => {
            route.get('/simple', () =>
                inertia.render('Home', {
                    last: inertia.scroll(new SimplePaginator({ data: [], perPage: 10, currentPage: 3, hasMore: false, path: '/' })),
                }),
            )
            route.get('/cursor', (request) => {
                const cursor = request.url.searchParams.get('cursor')
                return inertia.render('Home', {
                    feed: inertia.scroll(
                        new CursorPaginator({
                            data: [],
                            perPage: 10,
                            path: '/cursor',
                            nextCursor: 'next-one',
                            prevCursor: cursor === null ? null : 'previous-one',
                        }),
                    ),
                })
            })
        })
        assert.deepStrictEqual((await app.get('/simple', { headers: visit() })).inertiaPage().scrollProps?.last, {
            pageName: 'page',
            previousPage: 2,
            nextPage: null,
            currentPage: 3,
            reset: false,
        })
        assert.deepStrictEqual((await app.get('/cursor', { headers: visit() })).inertiaPage().scrollProps?.feed, {
            pageName: 'cursor',
            previousPage: null,
            nextPage: 'next-one',
            currentPage: 1,
            reset: false,
        })
        assert.deepStrictEqual((await app.get('/cursor?cursor=abc', { headers: visit() })).inertiaPage().scrollProps?.feed, {
            pageName: 'cursor',
            previousPage: 'previous-one',
            nextPage: 'next-one',
            currentPage: 'abc',
            reset: false,
        })
    })

    test('a custom wrapper, and metadata for a value that is not a paginator', async () => {
        const app = await page(() => ({
            items: inertia.scroll(
                { entries: [1, 2], at: 4 },
                {
                    wrapper: 'entries',
                    metadata: (value) => ({ pageName: 'p', previousPage: value.at - 1, nextPage: null, currentPage: value.at }),
                },
            ),
        }))
        const response = (await app.get('/', { headers: visit() })).inertiaPage()
        assert.deepStrictEqual(response.scrollProps, {
            items: { pageName: 'p', previousPage: 3, nextPage: null, currentPage: 4, reset: false },
        })
        assert.deepStrictEqual(response.mergeProps, ['items.entries'])
    })

    test('a value that is not a paginator, without metadata, is an error that says what to pass', async () => {
        const app = await page(() => ({ items: inertia.scroll([1, 2]) }))
        const logs = app.resolve(LogManager).fake()
        ;(await app.get('/', { headers: visit() })).assertServerError()
        logs.assertLogged('error', /inertia\.scroll\(\) at `items` needs a paginator/)
    })

    test('a deferred one is left out of the first visit and loaded with its group; nested ones go by path', async () => {
        const app = await page(() => ({
            users: inertia.scroll(() => people(1)).defer(),
            feed: { posts: inertia.scroll(() => people(1)).defer('feed') },
        }))
        const first = (await app.get('/', { headers: visit() })).inertiaPage()
        assert.deepStrictEqual(first.deferredProps, { default: ['users'], feed: ['feed.posts'] })
        assert.equal(first.scrollProps, undefined)
        const loaded = (await app.get('/', { headers: partial('Home', { only: ['feed.posts'] }) })).inertiaPage()
        assert.deepStrictEqual(Object.keys(loaded.scrollProps ?? {}), ['feed.posts'])
        assert.deepStrictEqual(loaded.mergeProps, ['feed.posts.data'])
        assert.equal(loaded.deferredProps, undefined)
    })
})

describe('live props', () => {
    const OrderShipped = defineEvent<{ orderId: number }>('orders.shipped', {
        broadcast: { on: ({ orderId }) => privateChannel(`orders.${orderId}`) },
    })
    const OrderUpdated = defineEvent<{ orderId: number }>('orders.updated', {
        broadcast: { on: ({ orderId }) => [privateChannel(`orders.${orderId}`), channel('orders')], as: 'OrderUpdated' },
    })
    const RoomJoined = defineEvent('rooms.joined', { broadcast: { on: () => presenceChannel('rooms.7') } })
    const Quiet = defineEvent<{ id: number }>('quiet')
    const Nowhere = defineEvent<{ ids: number[] }>('nowhere', { broadcast: { on: () => [] } })

    test('are sent like any prop, with the channel and name of each event that refreshes them in liveProps', async () => {
        const { calls, counted } = counter()
        const app = await page(() => ({ status: inertia.live(counted('status', 'shipped')).on(OrderShipped, { orderId: 42 }) }))
        const response = (await app.get('/', { headers: visit() })).inertiaPage()
        assert.equal(response.props.status, 'shipped')
        assert.deepStrictEqual(calls, { status: 1 })
        assert.deepStrictEqual(response.liveProps, {
            status: { listeners: [{ channel: { name: 'orders.42', type: 'private' }, events: ['orders.shipped'] }] },
        })
    })

    test("an event's broadcast name and every channel it goes out on; events on one channel share a listener", () => {
        const prop = inertia.live(1).on(OrderUpdated, { orderId: 1 }).on(OrderShipped, { orderId: 1 }).on(RoomJoined)
        assert.deepStrictEqual(prop.listeners, [
            { channel: { name: 'orders.1', type: 'private' }, events: ['OrderUpdated', 'orders.shipped'] },
            { channel: { name: 'orders', type: 'public' }, events: ['OrderUpdated'] },
            { channel: { name: 'rooms.7', type: 'presence' }, events: ['rooms.joined'] },
        ])
        assert.deepStrictEqual(inertia.live(1).on(OrderShipped, { orderId: 1 }).on(OrderShipped, { orderId: 1 }).listeners, [
            { channel: { name: 'orders.1', type: 'private' }, events: ['orders.shipped'] },
        ])
    })

    test('channels given instead of a payload win, and a name as broadcast goes with its channels', () => {
        const prop = inertia
            .live(1)
            .on(OrderShipped, [presenceChannel('rooms.1'), channel('orders')])
            .on('stock.changed', privateChannel('stock'))
            .on(Quiet, channel('quiet'))
        assert.deepStrictEqual(prop.listeners, [
            { channel: { name: 'rooms.1', type: 'presence' }, events: ['orders.shipped'] },
            { channel: { name: 'orders', type: 'public' }, events: ['orders.shipped'] },
            { channel: { name: 'stock', type: 'private' }, events: ['stock.changed'] },
            { channel: { name: 'quiet', type: 'public' }, events: ['quiet'] },
        ])
    })

    test('a throttle in milliseconds goes with the listeners', async () => {
        const app = await page(() => ({ status: inertia.live('shipped').on(OrderShipped, { orderId: 1 }).throttle('2 seconds') }))
        assert.deepStrictEqual((await app.get('/', { headers: visit() })).inertiaPage().liveProps?.status, {
            listeners: [{ channel: { name: 'orders.1', type: 'private' }, events: ['orders.shipped'] }],
            throttle: 2000,
        })
    })

    test('a partial reload lists the live props it carries, and those inside a function it ran', async () => {
        const { calls, counted } = counter()
        const app = await page(() => ({
            status: inertia.live(counted('status', 'shipped')).on(OrderShipped, { orderId: 1 }),
            other: 'value',
            stats: () => ({ total: 3, open: inertia.live(2).on(RoomJoined) }),
            order: { items: inertia.live(() => [1]).on(OrderUpdated, { orderId: 1 }) },
        }))
        const first = (await app.get('/', { headers: visit() })).inertiaPage()
        assert.deepStrictEqual(Object.keys(first.liveProps ?? {}), ['status', 'stats.open', 'order.items'])

        const reload = (await app.get('/', { headers: partial('Home', { only: ['status'] }) })).inertiaPage()
        assert.deepStrictEqual(Object.keys(reload.liveProps ?? {}), ['status'])
        const elsewhere = (await app.get('/', { headers: partial('Home', { only: ['other'] }) })).inertiaPage()
        assert.equal(elsewhere.liveProps, undefined)
        assert.equal(calls.status, 2, 'not evaluated for a reload of another prop')
        const inside = (await app.get('/', { headers: partial('Home', { only: ['stats.total'] }) })).inertiaPage()
        assert.deepStrictEqual(inside.props.stats, { total: 3, open: 2 })
        assert.deepStrictEqual(Object.keys(inside.liveProps ?? {}), ['stats.open'])
    })

    test('a request value that cannot be in a channel name answers 404 and is not reported; a mistake in the code still fails', async () => {
        const Placed = defineEvent<{ orderId: string }>('orders.placed', {
            broadcast: { on: ({ orderId }) => privateChannel(`orders.${orderId}`) },
        })
        const Broken = defineEvent<{ orderId: string }>('orders.broken', {
            broadcast: { on: ({ orderId }) => privateChannel(`private-orders.${orderId}`) },
        })
        const app = await inertiaApp((route) => {
            route.get('/orders/{order}', (request) =>
                inertia.render('Home', { status: inertia.live('placed').on(Placed, { orderId: request.param('order') }) }),
            )
            route.get('/broken/{order}', (request) =>
                inertia.render('Home', { status: inertia.live('placed').on(Broken, { orderId: request.param('order') }) }),
            )
        })
        const logs = app.resolve(LogManager).fake()
        const page = (await app.get('/orders/42', { headers: visit() })).inertiaPage()
        assert.deepStrictEqual(page.liveProps?.status, {
            listeners: [{ channel: { name: 'orders.42', type: 'private' }, events: ['orders.placed'] }],
        })
        for (const order of ['a%20b', 'a:b', 'a%0Ab', '%E2%98%83', 'x'.repeat(200)]) {
            ;(await app.get(`/orders/${order}`, { headers: visit() })).assertNotFound()
            ;(await app.get(`/orders/${order}`)).assertNotFound()
        }
        logs.assertNotLogged('error', /channel/)
        ;(await app.get('/broken/42', { headers: visit() })).assertServerError()
        logs.assertLogged('error', /privateChannel\('private-orders\.42'\): the prefix comes from the helper/)
        // Outside a response, .on() throws the channel's own error.
        assert.throws(() => inertia.live(1).on(Placed, { orderId: 'a b' }), {
            code: 'E_INVALID_CHANNEL',
            reason: 'characters',
            message: /a channel's name has letters/,
        })
    })

    test('with APP_DEBUG the 404 says which channel name the request value broke; without it, the 404 is plain', async () => {
        const Spaced = defineEvent<{ orderId: string }>('orders.spaced', {
            broadcast: { on: ({ orderId }) => privateChannel(`orders ${orderId}`) },
        })
        const routes: RouteFile = (route) => {
            route.get('/orders/{order}', (request) =>
                inertia.render('Home', { status: inertia.live('placed').on(Spaced, { orderId: request.param('order') }) }),
            )
        }
        const debug = await inertiaApp(routes, { env: { APP_DEBUG: 'true' } })
        const logs = debug.resolve(LogManager).fake()
        ;(await debug.get('/orders/42', { headers: visit() })).assertNotFound().assertSee('orders.spaced').assertSee('has letters, digits')
        const body = (await debug.get('/orders/42', { headers: { accept: 'application/json' } })).assertNotFound().json() as {
            message: string
        }
        assert.equal(
            body.message,
            'The live prop\'s event "orders.spaced" has no channel for this request, so it answers 404 (said because APP_DEBUG is true): ' +
                "privateChannel('orders 42'): a channel's name has letters, digits and the characters _ - = @ , . ; only, so subscribers can name it.",
        )
        logs.assertNotLogged('error', /channel/)

        const plain = await inertiaApp(routes)
        ;(await plain.get('/orders/42', { headers: visit() })).assertNotFound().assertSee('Not Found').assertDontSee('channel')
        ;(await plain.get('/orders/42', { headers: { accept: 'application/json' } }))
            .assertNotFound()
            .assertExactJson({ message: 'Not Found' })
        // The channel's error is the 404's cause, for a renderer or a reporter of the application's own.
        const rendered = await inertiaApp(routes, {
            configure: (builder) =>
                builder.withExceptions((exceptions) => {
                    exceptions.render(HttpError, (error) =>
                        json({ cause: (error.cause as { code?: string } | undefined)?.code ?? null }, 404),
                    )
                }),
        })
        ;(await rendered.get('/orders/42')).assertNotFound().assertExactJson({ cause: 'E_INVALID_CHANNEL' })
    })

    test('one that listens for nothing fails the response, and .on() says what it needs', async () => {
        const app = await page(() => ({ status: inertia.live('shipped') }))
        const logs = app.resolve(LogManager).fake()
        ;(await app.get('/', { headers: visit() })).assertServerError()
        logs.assertLogged(
            'error',
            'inertia.live() at `status` listens for no event, so nothing would refresh it. Name one: inertia.live(() => …).on(OrderShipped, { orderId }).',
        )

        const code = 'E_INVALID_LIVE_PROP'
        assert.throws(() => inertia.live(1).on(Quiet, { id: 1 }), {
            code,
            message:
                'inertia.live().on(): the event "quiet" is not broadcast, so a live prop cannot hear it. Give it broadcast options, or name the channels: .on(event, privateChannel(\'orders.1\')).',
        })
        assert.throws(() => inertia.live(1).on(Nowhere, { ids: [] }), {
            code,
            message:
                'inertia.live().on(): the event "nowhere" is broadcast on no channel for this payload, so a live prop cannot hear it. Name the channels: .on(event, privateChannel(\'orders.1\')).',
        })
        assert.throws(() => inertia.live(1).on('stock.changed' as never), {
            code,
            message:
                "inertia.live().on('stock.changed') names the event as it is broadcast, so the channels come with it: .on('stock.changed', privateChannel('orders.1')).",
        })
        assert.throws(() => inertia.live(1).on({} as never), {
            code,
            message:
                "inertia.live().on() takes an event and its payload, .on(OrderShipped, { orderId }), or the name an event is broadcast as with its channels: .on('orders.shipped', privateChannel('orders.1')).",
        })
    })
})
