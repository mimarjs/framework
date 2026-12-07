// Feature flags: decided once per scope and stored, so a scope keeps its answer across units of work; remembered within
// one unit of work, so its checks agree; rich values; other scopes, guests and application-wide features; changing,
// forgetting and purging values; the middleware; the fake and the lottery; discovery and the definition's checks.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { Application, StartupError } from 'mimarjs'
import { generateKey } from 'mimarjs/crypt'
import {
    defineFeature,
    FeatureManager,
    type FeatureStore,
    feature,
    lottery,
    MemoryFeatureStore,
    requireFeature,
    scopeKey,
} from 'mimarjs/feature'
import { Password } from 'mimarjs/hash'
import { json, text } from 'mimarjs/http'
import { schema } from 'mimarjs/schema'
import { createTestApp, type TestApplication, type TestOverrides } from 'mimarjs/testing'
import { testFeatureStore } from 'mimarjs/testing/conformance'
import { createUsersTable, User } from '../auth/fixture.ts'
import { checkoutButton } from '../fixtures/feature-app/app/features/checkout-button.ts'
import { holidayBanner } from '../fixtures/feature-app/app/features/holiday-banner.ts'
import { newDashboard } from '../fixtures/feature-app/app/features/new-dashboard.ts'
import { teamBilling } from '../fixtures/feature-app/app/features/team-billing.ts'
import { Team } from '../fixtures/feature-app/app/models/team.ts'

testFeatureStore('memory', () => new MemoryFeatureStore())

const basePath = join(import.meta.dirname, '..', 'fixtures', 'feature-app')

const env = { LOG_CHANNEL: 'null', DB_CONNECTION: 'sqlite', DB_DATABASE: ':memory:', CACHE_STORE: 'memory' }

const application = () =>
    Application.configure({ basePath })
        .withRouting((routing) => {
            routing.web((route) => {
                route.get('/dashboard', () => text('the new dashboard')).middleware(requireFeature(newDashboard))
                route.get('/banner', () => text('happy holidays')).middleware(requireFeature(holidayBanner))
                route
                    .get('/teams/{team}/billing', () => text('billing'))
                    .middleware(requireFeature(teamBilling, { for: (request) => Team.findOrFail(request.param('team')) }))
                route.get('/flags', async () => json(await feature.values([newDashboard, checkoutButton])))
            })
        })
        .create()

interface People {
    readonly staff: User
    readonly ada: User
    readonly grace: User
    readonly small: Team
    readonly large: Team
}

type Register = NonNullable<TestOverrides['register']>

async function withApp(
    body: (app: TestApplication, people: People) => Promise<void>,
    overrides: { env?: Record<string, string>; register?: Register } = {},
): Promise<void> {
    const app = await createTestApp(application(), {
        env: { ...env, ...overrides.env },
        ...(overrides.register === undefined ? {} : { register: overrides.register }),
    })
    try {
        const people = await app.app.scope(async () => {
            await createUsersTable()
            await schema.create('teams', (table) => {
                table.id()
                table.string('name')
                table.integer('seats')
            })
            const user = (name: string, email: string) => User.create({ name, email, password: new Password('secret-password') })
            return {
                staff: await user('Sam Staff', 'sam@staff.example'),
                ada: await user('Ada Lovelace', 'ada@example.com'),
                grace: await user('Grace Hopper', 'grace@example.com'),
                small: await Team.create({ name: 'Small', seats: 3 }),
                large: await Team.create({ name: 'Large', seats: 80 }),
            }
        }, 'test')
        await body(app, people)
    } finally {
        await app.app.close()
    }
}

const store = (app: TestApplication): FeatureStore => app.resolve(FeatureManager).store()

describe('deciding features', () => {
    test('a feature is decided once for each scope and stored, so the scope keeps its answer in later units of work', async () => {
        await withApp(async (app, { staff, ada, grace }) => {
            await app.app.scope(async () => lottery.fix([true, false]), 'test')
            assert.equal(await app.asUser(staff, () => feature.active(newDashboard)), true, 'staff get it without a draw')
            assert.equal(await app.asUser(ada, () => feature.active(newDashboard)), true, 'ada won the first draw')
            assert.equal(await app.asUser(grace, () => feature.active(newDashboard)), false, 'grace lost the second')

            await app.app.scope(async () => lottery.fix([false, true]), 'test')
            assert.equal(await app.asUser(ada, () => feature.active(newDashboard)), true)
            assert.equal(await app.asUser(grace, () => feature.inactive(newDashboard)), true)
            assert.deepEqual(
                await store(app).get([staff, ada, grace].map((user) => ({ feature: 'new-dashboard', scope: `auth_users|${user.id}` }))),
                [true, true, false],
                'stored under the table and key of each row',
            )
        })
    })

    test('within one unit of work every check agrees, even when another process changes the stored value', async () => {
        await withApp(async (app) => {
            await app.app.scope(async () => {
                lottery.alwaysWin()
                assert.equal(await feature.value(checkoutButton), 'blue')
                await store(app).set({ feature: 'checkout-button', scope: '__global' }, 'green')
                assert.equal(await feature.value(checkoutButton), 'blue', 'remembered for the rest of this unit of work')
            }, 'test')
            assert.equal(await app.app.scope(() => feature.value(checkoutButton), 'test'), 'green', 'the next one reads the store')
        })
    })

    test('concurrent checks of one scope run the function once, and a failure is not stored', async () => {
        await withApp(async (app, { ada }) => {
            let calls = 0
            let fail = true
            const slow = defineFeature('slow', async (user: User) => {
                calls += 1
                await new Promise((resolve) => setTimeout(resolve, 5))
                if (fail) throw new Error('the service is down')
                return user.id
            })
            await app.app.scope(async () => {
                await assert.rejects(Promise.all([feature.for(ada).value(slow), feature.for(ada).value(slow)]), /the service is down/)
                assert.equal(calls, 1)
                fail = false
                assert.equal(await feature.for(ada).value(slow), ada.id, 'the failure was forgotten, so the function ran again')
                assert.equal(calls, 2)
            }, 'test')
        })
    })

    test('a rich value is stored as it was decided, and active unless it is false', async () => {
        await withApp(async (app) => {
            const plan = defineFeature('plan', (team: Team) => (team.seats >= 50 ? { tier: 'large', limits: [10, 20] } : false))
            await app.app.scope(async () => {
                const [small, large] = await Promise.all([Team.findOrFail(1), Team.findOrFail(2)])
                assert.deepEqual(await feature.for(large).value(plan), { tier: 'large', limits: [10, 20] })
                assert.equal(await feature.for(large).active(plan), true)
                assert.equal(await feature.for(small).value(plan), false)
                assert.equal(await feature.for(small).active(plan), false)
            }, 'test')
        })
    })

    test('feature.for() checks another scope: a team, a string or a number', async () => {
        await withApp(async (app, { small, large }) => {
            const tenant = defineFeature('tenant-reports', (tenant: string) => tenant.startsWith('acme'))
            await app.app.scope(async () => {
                assert.equal(await feature.for(large).active(teamBilling), true)
                assert.equal(await feature.for(small).active(teamBilling), false)
                assert.equal(await feature.for('acme-eu').active(tenant), true)
                assert.equal(await feature.for('globex').active(tenant), false)
            }, 'test')
            assert.deepEqual(
                await store(app).get([
                    { feature: 'team-billing', scope: `teams|${large.id}` },
                    { feature: 'tenant-reports', scope: 'acme-eu' },
                ]),
                [true, true],
            )
        })
    })

    test('a feature that takes no argument has one value for the application, whoever checks it', async () => {
        await withApp(async (app, { ada, grace }) => {
            await app.app.scope(async () => lottery.fix([false]), 'test')
            assert.equal(await app.asUser(ada, () => feature.value(checkoutButton)), 'green')
            assert.equal(await app.asUser(grace, () => feature.value(checkoutButton)), 'green')
            assert.equal(await app.app.scope(() => feature.value(checkoutButton), 'test'), 'green')
            await app.app.scope(async () => {
                await assert.rejects(feature.for(ada).value(checkoutButton as never), {
                    code: 'E_FEATURE_SCOPE',
                    message:
                        'The feature "checkout-button" takes no scope: it has one value for the whole application. Check it with feature.active(checkout-button), without for().',
                })
            }, 'test')
        })
    })

    test('a guest has no value of a user feature and its function does not run; guests: true decides one value for all guests', async () => {
        await withApp(async (app, { staff }) => {
            await app.app.scope(async () => {
                lottery.alwaysWin()
                assert.equal(await feature.active(newDashboard), false)
                assert.equal(await feature.value(newDashboard), false)
                await assert.rejects(feature.activate(newDashboard), {
                    code: 'E_FEATURE_SCOPE',
                    message:
                        'Nobody is signed in, so feature.activate() has no user to change "new-dashboard" for. Name the scope: feature.for(user).',
                })
                assert.equal(await feature.active(holidayBanner), true)
                assert.equal(await feature.for(null).active(holidayBanner), true)
            }, 'test')
            assert.equal(await app.asUser(staff, () => feature.active(holidayBanner)), false)
            assert.deepEqual(await store(app).get([{ feature: 'holiday-banner', scope: '__guest' }]), [true])
            assert.deepEqual(await store(app).get([{ feature: 'new-dashboard', scope: '__guest' }]), [undefined])
        })
    })

    test('feature.values() gives several values by name, reading the store once for those not yet remembered', async () => {
        const reads: number[] = []
        const counting = new MemoryFeatureStore()
        const get = counting.get.bind(counting)
        counting.get = async (keys) => {
            reads.push(keys.length)
            return get(keys)
        }
        await withApp(
            async (app, { ada }) => {
                await counting.set({ feature: 'new-dashboard', scope: `auth_users|${ada.id}` }, true)
                await counting.set({ feature: 'checkout-button', scope: '__global' }, 'green')
                const values = await app.asUser(ada, () => feature.values([newDashboard, checkoutButton]))
                assert.deepEqual(values, { 'new-dashboard': true, 'checkout-button': 'green' })
                assert.deepEqual(reads, [2], 'one read for both')
                reads.length = 0
                await app.asUser(ada, async () => {
                    await feature.active(newDashboard)
                    assert.deepEqual(await feature.values([newDashboard, checkoutButton]), values)
                })
                assert.deepEqual(reads, [1, 1], 'the value already remembered is not read again')
                ;(await app.actingAs(ada).get('/flags')).assertOk().assertExactJson({ 'new-dashboard': true, 'checkout-button': 'green' })
            },
            { env: { FEATURE_STORE: 'counting' }, register: (registrar) => registrar.feature().extend('counting', () => counting) },
        )
    })
})

describe('changing values', () => {
    test('activate, deactivate and forget change one scope, and the unit of work sees the change at once', async () => {
        await withApp(async (app, { ada, grace }) => {
            const color = defineFeature('color', (_user: User): 'red' | 'green' | false => 'red')
            await app.app.scope(async () => {
                lottery.alwaysLose()
                const flags = feature.for(ada)
                assert.equal(await flags.active(newDashboard), false)
                await flags.activate(newDashboard)
                assert.equal(await flags.active(newDashboard), true)
                await flags.deactivate(newDashboard)
                assert.equal(await flags.active(newDashboard), false)
                await flags.activate(color, 'green')
                assert.equal(await flags.value(color), 'green')
                await flags.forget(color)
                assert.equal(await flags.value(color), 'red', 'decided again')
                assert.equal(await feature.for(grace).value(color), 'red')
            }, 'test')
            await app.asUser(grace, async () => {
                await feature.activate(newDashboard)
                assert.equal(await feature.active(newDashboard), true)
                await feature.forget(newDashboard)
            })
            assert.deepEqual(await store(app).get([{ feature: 'new-dashboard', scope: `auth_users|${grace.id}` }]), [undefined])
        })
    })

    test('activateForEveryone and deactivateForEveryone change every stored scope; scopes not yet decided still run the function', async () => {
        await withApp(async (app, { staff, ada, grace }) => {
            await app.app.scope(async () => {
                lottery.alwaysLose()
                assert.equal(await feature.for(ada).active(newDashboard), false)
                assert.equal(await feature.for(staff).active(newDashboard), true)
                await feature.activateForEveryone(newDashboard)
                assert.equal(await feature.for(ada).active(newDashboard), true, 'the unit of work forgot what it remembered')
                await feature.deactivateForEveryone(newDashboard)
                assert.equal(await feature.for(staff).active(newDashboard), false)
            }, 'test')
            await app.app.scope(async () => {
                lottery.alwaysWin()
                assert.equal(await feature.for(grace).active(newDashboard), true, 'grace had nothing stored, so she was decided')
                assert.equal(await feature.for(ada).active(newDashboard), false)
            }, 'test')
        })
    })

    test('a value that is not JSON data is refused, whether decided or given', async () => {
        await withApp(async (app, { ada }) => {
            const broken = defineFeature('broken', () => undefined as never)
            await app.app.scope(async () => {
                await assert.rejects(feature.value(broken), {
                    code: 'E_FEATURE_VALUE',
                    message:
                        'The function of the feature "broken" returned undefined. A feature is true or false, or JSON data such as \'blue\'; every value but false is active.',
                })
                await assert.rejects(feature.for(ada).activate(newDashboard, (() => true) as never), { code: 'E_FEATURE_VALUE' })
                await assert.rejects(feature.active('new-dashboard' as never), {
                    code: 'E_INVALID_FEATURE',
                    message: 'feature.active() takes a feature made by defineFeature(): feature.active(newDashboard).',
                })
            }, 'test')
        })
    })
})

describe('purging', () => {
    test('feature:purge removes the features named, all but those excepted, or only those the code no longer defines', async () => {
        await withApp(async (app, { ada }) => {
            const values = store(app)
            const seed = async () => {
                for (const name of ['new-dashboard', 'team-billing', 'old-banner', 'old-search']) {
                    await values.set({ feature: name, scope: `auth_users|${ada.id}` }, true)
                }
            }
            const left = async () =>
                (
                    await values.get(
                        ['new-dashboard', 'team-billing', 'old-banner', 'old-search'].map((name) => ({
                            feature: name,
                            scope: `auth_users|${ada.id}`,
                        })),
                    )
                ).map((value) => value !== undefined)
            await seed()
            ;(await app.command('feature:purge old-banner'))
                .assertSuccessful()
                .assertOutputContains('Removed 1 stored value of old-banner.')
            assert.deepEqual(await left(), [true, true, false, true])
            ;(await app.command('feature:purge --except-defined'))
                .assertSuccessful()
                .assertOutputContains('Removed 1 stored value of the other features.')
            assert.deepEqual(await left(), [true, true, false, false])
            await seed()
            ;(await app.command('feature:purge --except=team-billing --except=old-search')).assertSuccessful()
            assert.deepEqual(await left(), [false, true, false, true])
            ;(await app.command('feature:purge')).assertSuccessful().assertOutputContains('Removed 2 stored values of every feature.')
            assert.deepEqual(await left(), [false, false, false, false])
            await seed()
            assert.equal(await app.app.scope(() => feature.purge([newDashboard, 'old-banner']), 'test'), 2)
            assert.deepEqual(await left(), [false, true, false, true])
        })
    })
})

describe('requireFeature()', () => {
    test('answers 400 when the feature is inactive for the signed-in user or a guest, and lets the request through when active', async () => {
        await withApp(async (app, { staff, ada }) => {
            await app.app.scope(async () => lottery.alwaysLose(), 'test')
            ;(await app.actingAs(staff).get('/dashboard')).assertOk().assertSee('the new dashboard')
            ;(await app.actingAs(ada).get('/dashboard')).assertStatus(400)
            ;(await app.get('/dashboard')).assertStatus(400)
            ;(await app.get('/banner')).assertOk()
            ;(await app.actingAs(staff).get('/banner')).assertStatus(400)
        })
    })

    test('finds another scope with { for }, here the team in the route', async () => {
        await withApp(async (app, { small, large }) => {
            ;(await app.get(`/teams/${large.id}/billing`)).assertOk().assertSee('billing')
            ;(await app.get(`/teams/${small.id}/billing`)).assertStatus(400)
            ;(await app.get('/teams/99/billing')).assertNotFound()
        })
    })

    test('refuses what is not a feature when the route is defined', () => {
        assert.throws(() => requireFeature('new-dashboard' as never), { code: 'E_INVALID_FEATURE' })
        assert.throws(() => requireFeature(teamBilling, { from: () => null } as never), { code: 'E_INVALID_FEATURE' })
    })
})

describe('feature.fake() and the lottery', () => {
    test('a faked feature has the value given for every scope, or the value a function gives for each, and stores nothing', async () => {
        await withApp(async (app, { staff, ada, grace }) => {
            await app.app.scope(async () => {
                feature.fake({ 'new-dashboard': false, 'checkout-button': 'green' })
                assert.equal(await feature.for(staff).active(newDashboard), false)
                assert.equal(await feature.value(checkoutButton), 'green')
                feature.fake({ 'new-dashboard': (user: User) => user.id === ada.id })
                assert.equal(await feature.for(ada).active(newDashboard), true, 'the fake replaced what was remembered')
                assert.equal(await feature.for(grace).active(newDashboard), false)
                assert.throws(() => feature.fake({ 'new-dashboard': undefined }), { code: 'E_FEATURE_VALUE' })
            }, 'test')
            ;(await app.actingAs(ada).get('/dashboard')).assertOk()
            ;(await app.actingAs(staff).get('/dashboard')).assertStatus(400)
            assert.deepEqual(await store(app).get([{ feature: 'new-dashboard', scope: `auth_users|${ada.id}` }]), [undefined])
        })
    })

    test('lottery() draws at random, or as the test says: always win, always lose, fixed results, then as before', async () => {
        await withApp(async (app) => {
            await app.app.scope(async () => {
                assert.equal(lottery(0, 10), false)
                assert.equal(lottery(10, 10), true)
                lottery.alwaysWin()
                assert.equal(lottery(1, 1_000_000), true)
                lottery.fix([false, true])
                assert.deepEqual([lottery(1, 2), lottery(1, 2), lottery(1, 2)], [false, true, true])
                lottery.alwaysLose()
                assert.equal(lottery(999, 1000), false)
                lottery.reset()
                assert.equal(lottery(1, 1), true)
                assert.throws(() => lottery(2, 1), {
                    code: 'E_INVALID_FEATURE',
                    message: 'lottery(2, 1): the odds are whole numbers, chances out of at least 1: lottery(1, 100).',
                })
                assert.throws(() => lottery(1, 0), { code: 'E_INVALID_FEATURE' })
                assert.throws(() => lottery.fix(['yes'] as never), { code: 'E_INVALID_FEATURE' })
            }, 'test')
        })
        assert.equal(lottery(1, 1), true, 'outside an application, at random')
        assert.equal(lottery(0, 1), false)
    })
})

describe('scopes, stores and startup', () => {
    test("a scope's key is a row's table and key, or the string or number itself; other scopes are refused", async () => {
        await withApp(async (app, { ada }) => {
            await app.app.scope(async () => {
                assert.equal(scopeKey(ada), `auth_users|${ada.id}`)
                assert.equal(scopeKey('acme'), 'acme')
                assert.equal(scopeKey(42), '42')
                assert.equal(app.resolve(FeatureManager).config.store, 'memory', 'tests keep values in memory')
                assert.throws(() => scopeKey({ id: 1 }), {
                    code: 'E_FEATURE_SCOPE',
                    message: "A feature's scope is a model's row, such as a User or a Team, a string or a number.",
                })
                assert.throws(() => scopeKey(Number.NaN), { code: 'E_FEATURE_SCOPE' })
            }, 'test')
        })
    })

    test('discovery finds the features of app/features and refuses two with one name; FEATURE_STORE must be a store', async () => {
        const fresh = (overrides: Parameters<ReturnType<typeof application>['fresh']>[0]) => application().fresh(overrides)
        const app = fresh({ env: { ...env, APP_KEY: generateKey() } })
        await app.boot()
        try {
            assert.deepEqual(
                app.discovered.find((item) => item.kind === 'feature' && item.name === 'new-dashboard'),
                { kind: 'feature', name: 'new-dashboard', source: 'app/features/new-dashboard.ts newDashboard' },
            )
            assert.deepEqual(
                app
                    .resolve(FeatureManager)
                    .defined()
                    .map((each) => each.name)
                    .sort(),
                ['checkout-button', 'holiday-banner', 'new-dashboard', 'team-billing'],
            )
            assert.equal(app.resolve(FeatureManager).config.store, 'database', 'outside tests, a named database keeps the values')
        } finally {
            await app.close()
        }
        const twin = defineFeature('new-dashboard', () => true)
        const clash = fresh({ env: { ...env, APP_KEY: generateKey() }, register: (registrar) => registrar.add(twin) })
        await assert.rejects(clash.boot(), (error: unknown) => {
            assert.ok(error instanceof StartupError)
            assert.deepEqual(
                error.problems.filter((problem) => problem.code === 'E_DUPLICATE_FEATURE').map((problem) => problem.message),
                ['Two features are named "new-dashboard":\n  app.add()\n  app/features/new-dashboard.ts newDashboard'],
            )
            return true
        })
        const unknown = fresh({ env: { ...env, APP_KEY: generateKey(), FEATURE_STORE: 'redis' } })
        await assert.rejects(unknown.boot(), (error: unknown) => {
            assert.ok(error instanceof StartupError)
            assert.ok(
                error.problems.some(
                    (problem) =>
                        problem.message ===
                        'FEATURE_STORE is "redis", which is not a feature store. Use database or memory, or register one with app.feature().extend().',
                ),
            )
            return true
        })
    })

    test('defineFeature() refuses a definition that cannot work', () => {
        assert.throws(() => defineFeature('', () => true), { code: 'E_INVALID_FEATURE' })
        assert.throws(() => defineFeature(' padded', () => true), { code: 'E_INVALID_FEATURE' })
        assert.throws(() => defineFeature('no-function', undefined as never), {
            code: 'E_INVALID_FEATURE',
            message:
                'defineFeature(): the feature "no-function" needs the function that decides it: defineFeature(\'no-function\', (user: User) => user.isStaff()).',
        })
        assert.throws(() => defineFeature('global-guests', () => true, { guests: true } as never), { code: 'E_INVALID_FEATURE' })
        assert.throws(() => defineFeature('bad-options', (_user: User | null) => true, { guests: 'yes' } as never), {
            code: 'E_INVALID_FEATURE',
        })
        const flag = defineFeature('frozen', (_user: User) => true)
        assert.ok(Object.isFrozen(flag))
        assert.equal(flag.global, false)
        assert.equal(defineFeature('everyone', () => true).global, true)
    })
})
