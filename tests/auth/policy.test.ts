// Authorization: policies, abilities by reference, before, guests, decisions, and how denials answer over HTTP and in
// inputs. Users are set with actingAs, so no database is needed.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { abort } from 'mimarjs'
import {
    allow,
    allowGuests,
    AuthenticationError,
    AuthorizationError,
    authorize,
    can,
    definePolicy,
    deny,
    denyAsNotFound,
} from 'mimarjs/auth'
import { type HttpRequest, json, text } from 'mimarjs/http'
import { createTestApp, type TestApplication } from 'mimarjs/testing'
import { anyone, input, v } from 'mimarjs/validation'
import { setup } from '../fixtures/app/bootstrap.ts'
import { home, showLogin, User } from './fixture.ts'

class Post {
    readonly id: number
    readonly userId: number
    readonly published: boolean

    constructor(id: number, userId: number, published = false) {
        this.id = id
        this.userId = userId
        this.published = published
    }
}

const member = (id: number, email = `user${id}@example.com`) => ({ id, email }) as unknown as User
const admin = member(9, 'admin@example.com')
const banned = member(8, 'banned@example.com')
const draft = new Post(1, 1)
const published = new Post(2, 2, true)
const posts = new Map([
    [1, draft],
    [2, published],
])

/** What ran, in order: `before update`, `update`. */
let calls: string[] = []

const PostPolicy = definePolicy({
    before(user: User, ability: string) {
        calls.push(`before ${ability}`)
        if (user.email === 'admin@example.com' && ability !== 'forceDelete') return true
        if (user.email === 'banned@example.com') return false
    },
    view: allowGuests((user, post: Post) => {
        calls.push('view')
        return post.published || user?.id === post.userId
    }),
    create: (user: User) => {
        calls.push('create')
        return user.email.endsWith('@example.com')
    },
    update: (user: User, post: Post) => {
        calls.push('update')
        return user.id === post.userId || denyAsNotFound()
    },
    delete: (user: User, post: Post) => (user.id === post.userId ? allow() : deny('Only the author can delete a post.')),
    forceDelete: async (user: User, post: Post) => {
        await Promise.resolve()
        return user.id === post.userId
    },
    broken: (_user: User) => undefined as unknown as boolean,
})

const AdminPolicy = definePolicy({
    viewDashboard: async (user: User) => user.email === 'admin@example.com' || deny('Admins only.'),
})

function post(request: HttpRequest<{ id: string }>): Post {
    return posts.get(request.paramInt('id')) ?? abort(404)
}

const StorePost = input({ title: v.string().required() }).authorize(() => can(PostPolicy.create))

function decided(kind: string) {
    const decisions: Record<string, () => unknown> = {
        allow: () => allow(),
        deny: () => deny('Not today.'),
        hidden: () => denyAsNotFound(),
        nothing: () => undefined,
    }
    return input({ title: v.string() }).authorize(decisions[kind] as never)
}

const application = setup
    .withRouting((routing) => {
        routing.web((route) => {
            route.get('/login', showLogin)
            route.get('/home', home)
            route.get('/posts/{id}', async (request: HttpRequest<{ id: string }>) => {
                await authorize(PostPolicy.view, post(request))
                return text('a post')
            })
            route.put('/posts/{id}', async (request: HttpRequest<{ id: string }>) => {
                await authorize(PostPolicy.update, post(request))
                return text('updated')
            })
            route.delete('/posts/{id}', async (request: HttpRequest<{ id: string }>) => {
                await authorize(PostPolicy.delete, post(request))
                return text('deleted')
            })
            route.get('/posts/{id}/flags', async (request: HttpRequest<{ id: string }>) =>
                json({ canEdit: await can(PostPolicy.update, post(request)), canDelete: await can(PostPolicy.delete, post(request)) }),
            )
            route.post('/posts', async (request: HttpRequest) => json(await request.validate(StorePost)))
            route.post('/decided/{kind}', async (request: HttpRequest<{ kind: string }>) =>
                json(await request.validate(decided(request.param('kind')))),
            )
            route.post('/unauthorized', async (request: HttpRequest) => json(await request.validate(input({ title: v.string() }) as never)))
            route.get('/dashboard', async () => {
                await authorize(AdminPolicy.viewDashboard)
                return text('dashboard')
            })
            route.get('/missing', () => abort(404))
        })
    })
    .withAuth((auth) => {
        auth.session(User)
        auth.pages({ login: showLogin, home })
    })
    .create()

async function withApp(work: (instance: TestApplication) => Promise<void>, env: Record<string, string> = {}): Promise<void> {
    const instance = await createTestApp(application, { env: { LOG_CHANNEL: 'null', ...env } })
    try {
        await work(instance)
    } finally {
        await instance.app.close()
    }
}

describe('authorize() and can()', () => {
    test('an ability allows, denies with a message, or denies as not found', async () => {
        await withApp(async (instance) => {
            const author = member(1)
            await instance.asUser(author, () => authorize(PostPolicy.update, draft))
            await instance.asUser(author, () => authorize(PostPolicy.delete, draft))
            await assert.rejects(
                instance.asUser(author, () => authorize(PostPolicy.delete, published)),
                (error: unknown) => {
                    assert.ok(error instanceof AuthorizationError)
                    assert.equal(error.status, 403)
                    assert.equal(error.code, 'E_UNAUTHORIZED')
                    assert.equal(error.message, 'Only the author can delete a post.')
                    return true
                },
            )
            await assert.rejects(
                instance.asUser(author, () => authorize(PostPolicy.update, published)),
                (error: unknown) => {
                    assert.ok(error instanceof AuthorizationError)
                    assert.equal(error.status, 404)
                    assert.equal(error.code, 'E_HTTP_404')
                    assert.equal(error.message, 'Not Found')
                    return true
                },
            )
            await instance.asUser(author, () => authorize(PostPolicy.create))
            await assert.rejects(
                instance.asUser(member(3, 'x@elsewhere.test'), () => authorize(PostPolicy.create)),
                {
                    message: 'This action is unauthorized.',
                },
            )
            assert.equal(await instance.asUser(author, () => can(PostPolicy.update, draft)), true)
            assert.equal(await instance.asUser(author, () => can(PostPolicy.update, published)), false)
            assert.equal(await instance.asUser(author, () => can(PostPolicy.forceDelete, draft)), true)
            assert.equal(await instance.asUser(author, () => can(PostPolicy.forceDelete, published)), false)
        })
    })

    test('a plain ability never sees a guest; allowGuests() lets one through with null', async () => {
        await withApp(async (instance) => {
            calls = []
            await assert.rejects(
                instance.app.scope(() => authorize(PostPolicy.update, draft)),
                AuthenticationError,
            )
            assert.equal(await instance.app.scope(() => can(PostPolicy.update, draft)), false)
            assert.deepEqual(calls, [], 'neither before nor the ability ran')
            await instance.app.scope(() => authorize(PostPolicy.view, published))
            assert.equal(await instance.app.scope(() => can(PostPolicy.view, draft)), false)
            assert.deepEqual(calls, ['view', 'view'], 'before is skipped for guests')
        })
    })

    test('before runs first: true allows, false denies, nothing falls through to the ability', async () => {
        await withApp(async (instance) => {
            calls = []
            await instance.asUser(admin, () => authorize(PostPolicy.update, draft))
            assert.deepEqual(calls, ['before update'])
            calls = []
            assert.equal(await instance.asUser(admin, () => can(PostPolicy.forceDelete, draft)), false)
            assert.deepEqual(calls, ['before forceDelete'])
            calls = []
            await assert.rejects(
                instance.asUser(banned, () => authorize(PostPolicy.view, published)),
                {
                    message: 'This action is unauthorized.',
                },
            )
            assert.deepEqual(calls, ['before view'])
            calls = []
            await instance.asUser(member(1), () => authorize(PostPolicy.update, draft))
            assert.deepEqual(calls, ['before update', 'update'])
        })
    })

    test('a lone function is an ability too', async () => {
        await withApp(async (instance) => {
            const isOne = (user: User) => user.id === 1
            assert.equal(await instance.asUser(member(1), () => can(isOne)), true)
            assert.equal(await instance.asUser(member(2), () => can(isOne)), false)
            const guestsOnly = allowGuests((user) => user === null)
            assert.equal(await instance.app.scope(() => can(guestsOnly)), true)
            assert.equal(await instance.asUser(member(1), () => can(guestsOnly)), false)
        })
    })

    test('mistakes are named', async () => {
        await withApp(async (instance) => {
            await assert.rejects(
                instance.asUser(member(1), () => authorize(PostPolicy.broken)),
                {
                    code: 'E_INVALID_VERDICT',
                    message: 'The ability broken returned nothing. An ability returns true, false, allow(), deny() or denyAsNotFound().',
                },
            )
            await assert.rejects(
                instance.asUser(member(1), () => authorize('update' as unknown as typeof PostPolicy.create)),
                {
                    code: 'E_NOT_AN_ABILITY',
                    message:
                        /authorize\(\) takes an ability, not string update: authorize\(PostPolicy\.update, post\)\. Abilities are passed by reference, never by name\./,
                },
            )
            assert.throws(() => definePolicy({ update: 'yes' } as never), {
                code: 'E_INVALID_POLICY',
                message: 'definePolicy(): "update" is not a function. Every key of a policy is an ability, except before.',
            })
            assert.throws(() => definePolicy({ before: true } as never), { code: 'E_INVALID_POLICY' })
            assert.throws(() => allowGuests('view' as never), { code: 'E_NOT_AN_ABILITY' })
        })
    })

    test('a policy is frozen, its abilities keep their names, and before is not one of them', () => {
        assert.ok(Object.isFrozen(PostPolicy))
        assert.equal(PostPolicy.update.name, 'update')
        assert.equal('before' in PostPolicy, false)
        assert.deepEqual(Object.keys(AdminPolicy), ['viewDashboard'])
    })
})

describe('denials over HTTP', () => {
    test('403 with the message, a 404 that looks like any other, and 401 or the login page for guests', async () => {
        await withApp(async (instance) => {
            const author = instance.actingAs(member(1))
            ;(await author.put('/posts/1')).assertOk()
            ;(await author.delete('/posts/2', { headers: { accept: 'application/json' } }))
                .assertForbidden()
                .assertJson({ message: 'Only the author can delete a post.' })
            const hidden = await author.put('/posts/2', { headers: { accept: 'application/json' } })
            const missing = await author.get('/missing', { headers: { accept: 'application/json' } })
            hidden.assertNotFound()
            assert.equal(hidden.text, missing.text)
            const hiddenPage = await author.put('/posts/2')
            const missingPage = await author.get('/missing')
            assert.equal(hiddenPage.status, 404)
            assert.equal(hiddenPage.text, missingPage.text)
            ;(await instance.put('/posts/1')).assertRedirect('/login')
            ;(await instance.put('/posts/1', { headers: { accept: 'application/json' } })).assertUnauthorized()
            ;(await instance.get('/posts/2')).assertOk()
            ;(await instance.get('/posts/1')).assertForbidden()
            ;(await instance.actingAs(admin).get('/dashboard')).assertOk()
            ;(await author.get('/dashboard')).assertForbidden().assertSee('Admins only.')
        })
    })

    test('can() gives UI flags for props', async () => {
        await withApp(async (instance) => {
            ;(await instance.actingAs(member(1)).get('/posts/1/flags')).assertExactJson({ canEdit: true, canDelete: true })
            ;(await instance.actingAs(member(1)).get('/posts/2/flags')).assertExactJson({ canEdit: false, canDelete: false })
            ;(await instance.get('/posts/1/flags')).assertExactJson({ canEdit: false, canDelete: false })
        })
    })
})

describe('inputs authorize with abilities and decisions', () => {
    test('an authorizer may use can()', async () => {
        await withApp(async (instance) => {
            ;(await instance.actingAs(member(1)).post('/posts', { json: { title: 'Hello' } })).assertOk().assertJson({ title: 'Hello' })
            ;(await instance.actingAs(member(3, 'x@elsewhere.test')).post('/posts', { json: { title: 'Hello' } }))
                .assertForbidden()
                .assertJson({ message: 'This action is unauthorized.' })
            ;(await instance.post('/posts', { json: { title: 'Hello' } })).assertForbidden()
        })
    })

    test('an authorizer may return a decision', async () => {
        await withApp(async (instance) => {
            const body = { json: { title: 'Hi' } }
            ;(await instance.post('/decided/allow', body)).assertOk()
            ;(await instance.post('/decided/deny', body)).assertForbidden().assertJson({ message: 'Not today.' })
            const hidden = await instance.post('/decided/hidden', body)
            hidden.assertNotFound()
            assert.equal(hidden.text, (await instance.get('/missing', { headers: { accept: 'application/json' } })).text)
            ;(await instance.post('/decided/nothing', body)).assertServerError()
        })
    })

    test('request.validate() refuses an input without authorization, and says how to give it one', async () => {
        await withApp(
            async (instance) => {
                const response = await instance.post('/unauthorized', { json: { title: 'x' } })
                response.assertServerError()
                assert.match(response.text, /E_INPUT_NOT_AUTHORIZED/)
                assert.match(response.text, /request\.validate\(\) takes an input that says who may send it/)
            },
            { APP_DEBUG: 'true' },
        )
    })

    test('anyone stays the way to say anyone may send an input', async () => {
        const SignUp = input({ email: v.string().required() }).authorize(anyone)
        assert.deepEqual(await SignUp.validate({ email: 'a@example.com' }), { email: 'a@example.com' })
    })
})
