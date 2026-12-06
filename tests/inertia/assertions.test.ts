// The test client's Inertia helpers: assertInertia() and its page assertions, and reloading a page as the client does.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { json } from 'mimarjs/http'
import { inertia } from 'mimarjs/inertia'
import { TestResponse } from 'mimarjs/testing'
import { inertiaApp, visit } from './app.ts'

const users = [
    { id: 1, name: 'Ada' },
    { id: 2, name: 'Grace' },
]

async function app() {
    return inertiaApp(
        (route) => {
            route.get('/users', () => {
                inertia.flash({ toast: 'Hello' })
                return inertia.render('Users/Index', {
                    users,
                    count: () => users.length,
                    roles: inertia.optional(() => ['admin']),
                    stats: inertia.defer(() => ({ visits: 42 })),
                    activity: inertia.defer(() => ['Signed in'], { group: 'activity' }),
                    posts: inertia.merge([1]),
                })
            })
            route.get('/data', () => json({ ok: true }))
        },
        { inertia: { version: 'v3' } },
    )
}

describe('assertInertia()', () => {
    test('reads the page of a first visit and of an Inertia visit alike', async () => {
        const test = await app()
        for (const headers of [{}, visit('v3')]) {
            ;(await test.get('/users', { headers })).assertInertia('Users/Index', (page) =>
                page
                    .url('/users')
                    .version('v3')
                    .has('users', 2)
                    .hasAll('users.0.name', 'count')
                    .where('users.1.name', 'Grace')
                    .where('count', (value: unknown) => value === 2)
                    .missingAll('roles', 'stats')
                    .deferred('default', ['stats'])
                    .hasFlash('toast', 'Hello')
                    .missingFlash('error'),
            )
        }
    })

    test('gives the page and its props to read', async () => {
        const response = await (await app()).get('/users', { headers: visit('v3') })
        response.assertInertia('Users/Index', (page) => {
            assert.equal(page.prop('users.0.name'), 'Ada')
            assert.deepStrictEqual(page.prop<string[]>('posts'), [1])
            assert.deepStrictEqual(page.page.mergeProps, ['posts'])
        })
        assert.equal(response.inertiaPage().component, 'Users/Index')
    })

    test('fails with what the page has instead', async () => {
        const response = await (await app()).get('/users', { headers: visit('v3') })
        const fails = (check: Parameters<TestResponse['assertInertia']>[1], message: RegExp) =>
            assert.throws(() => response.assertInertia(undefined, check), message)
        assert.throws(() => response.assertInertia('Users/Show'), /GET \/users rendered Users\/Index, not Users\/Show/)
        fails((page) => page.has('nope'), /has no prop nope\. Its props: \{"errors":\{\}/)
        fails((page) => page.has('users', 3), /The prop users of GET \/users has 2 items, not 3/)
        fails((page) => page.missing('count'), /has the prop count, which should be missing: 2/)
        fails((page) => page.where('count', 3), /The prop count of GET \/users is not the expected value/)
        fails((page) => page.where('count', () => false), /The prop count of GET \/users failed the check: 2/)
        fails((page) => page.deferred('default', ['activity']), /defers \{"default":\["stats"\],"activity":\["activity"\]\}/)
        fails((page) => page.hasFlash('error'), /has no flash data error\. Its flash: \{"toast":"Hello"\}/)
        fails((page) => page.version('v2'), /has the asset version "v3", not "v2"/)
    })

    test('fails on a response that is not an Inertia page', async () => {
        const response = await (await app()).get('/data')
        assert.throws(() => response.assertInertia(), /GET \/data is not an Inertia page: there is no page object in it/)
    })
})

describe('reloading a page', () => {
    test('inertiaReload() asks for the page again as a partial reload of its component, with its version', async () => {
        const page = await (await app()).get('/users')
        const only = await page.inertiaReload({ only: ['roles'] })
        only.assertOk().assertHeader('x-inertia', 'true')
        assert.deepStrictEqual(only.inertiaPage().props, { errors: {}, roles: ['admin'] })
        const except = await page.inertiaReload({ except: ['users', 'count'] })
        // A partial reload skips the first visit's exclusions: optional and deferred props come with the rest.
        except.assertInertia('Users/Index', (reloaded) => reloaded.missingAll('users', 'count').hasAll('roles', 'stats', 'posts'))
        const reset = await page.inertiaReload({ only: ['count'], reset: ['posts'] })
        assert.deepStrictEqual(reset.inertiaPage().props, { errors: {}, count: 2, posts: [1] })
        assert.equal(reset.inertiaPage().mergeProps, undefined)
        const all = await page.inertiaReload({ headers: { 'x-inertia-except-once-props': '' } })
        all.assertInertia('Users/Index', (reloaded) => reloaded.has('users').missing('roles').deferred('default', ['stats']))
    })

    test('loadDeferredProps() loads every deferred group, or the groups it names', async () => {
        const page = await (await app()).get('/users', { headers: visit('v3') })
        const every = await page.loadDeferredProps()
        assert.deepStrictEqual(every.inertiaPage().props, { errors: {}, stats: { visits: 42 }, activity: ['Signed in'] })
        const one = await page.loadDeferredProps('activity')
        assert.deepStrictEqual(one.inertiaPage().props, { errors: {}, activity: ['Signed in'] })
        await assert.rejects(page.loadDeferredProps('charts'), /defers no props in the group "charts"/)
    })

    test('a response the test client did not make cannot reload', async () => {
        const page = { component: 'Home', props: {}, url: '/', version: '' }
        const response = new TestResponse('GET /', 200, new Headers({ 'x-inertia': 'true' }), JSON.stringify(page))
        await assert.rejects(response.inertiaReload(), /was not made by a test application, so its page cannot reload/)
    })
})
