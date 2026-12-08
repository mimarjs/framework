// Session authentication on SQLite. PostgreSQL and MySQL run the same suite from the integration database tests. Then
// what signing out does to a copy of the session cookie, on each session driver.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { Password } from 'mimarjs/hash'
import { session } from 'mimarjs/session'
import { createTestApp, TestApplication, type TestResponse } from 'mimarjs/testing'
import { application, createUsersTable, User } from './fixture.ts'
import { testSessionAuth } from './session-auth.ts'

testSessionAuth('sqlite', { DB_CONNECTION: 'sqlite', DB_DATABASE: ':memory:' })

const databases = new Set((process.env.TEST_DATABASES ?? 'sqlite').split(',').map((name) => name.trim()))
const password = 'correct-horse-battery'

async function start(env: Record<string, string>): Promise<TestApplication> {
    const instance = await createTestApp(application, {
        env: { LOG_CHANNEL: 'null', HASH_COST: 'low', DB_CONNECTION: 'sqlite', DB_DATABASE: ':memory:', ...env },
    })
    await instance.app.scope(async () => {
        await createUsersTable()
        if (env.SESSION_DRIVER === 'database') await session.createTable()
        await User.create({ name: 'Ada', email: 'ada@example.com', password: new Password(password), emailVerifiedAt: null })
    })
    return instance
}

/** The session cookie a response set, as sent on the wire (encrypted). */
function sessionCookie(instance: TestApplication, response: TestResponse): string {
    const cookie = response.cookies().find((item) => item.name === instance.config.session.cookie && !item.expired)
    assert.ok(cookie, 'the session cookie is set')
    return cookie.value
}

/** A browser with nothing but this session cookie. */
function holding(instance: TestApplication, cookie: string): TestApplication {
    return new TestApplication(instance.app, instance.clock).withUnencryptedCookie(instance.config.session.cookie, cookie)
}

/** Signs in on a browser, copies its session cookie, signs out there, and returns the copy. */
async function copyThenSignOut(instance: TestApplication): Promise<string> {
    const browser = new TestApplication(instance.app, instance.clock)
    ;(await browser.post('/login', { json: { email: 'ada@example.com', password } })).assertRedirect('/home')
    const copy = sessionCookie(instance, await browser.get('/whoami'))
    ;(await holding(instance, copy).get('/whoami')).assertJson({ check: true, email: 'ada@example.com' })
    ;(await browser.post('/logout')).assertRedirect('/')
    await browser.assertGuest()
    return copy
}

describe('a copy of the session cookie taken before signing out', () => {
    const redis = { REDIS_URL: process.env.TEST_REDIS_URL ?? 'redis://127.0.0.1:56379', SESSION_COOKIE: 'mimar-test-auth-session' }
    const drivers: [driver: string, env: Record<string, string>, skip: string | false][] = [
        ['database', {}, false],
        ['file', {}, false],
        ['memory', {}, false],
        ['redis', redis, !databases.has('redis') && 'TEST_DATABASES does not name redis'],
    ]
    for (const [driver, env, skip] of drivers) {
        test(`is a guest after it with the ${driver} driver`, { skip }, async () => {
            const instance = await start({ SESSION_DRIVER: driver, ...env })
            try {
                const copy = await copyThenSignOut(instance)
                ;(await holding(instance, copy).get('/whoami')).assertJson({ check: false })
            } finally {
                await instance.app.close()
            }
        })
    }

    test('stays signed in with the cookie driver, renewed each time it is used, until the password changes', async () => {
        const instance = await start({ SESSION_DRIVER: 'cookie' })
        try {
            const copy = await copyThenSignOut(instance)
            // The whole session is in the cookie: signing out sends the browser a new one and cannot recall the copy.
            let cookie = copy
            for (let round = 0; round < 3; round++) {
                instance.travel('110 minutes')
                const response = await holding(instance, cookie).get('/whoami')
                response.assertJson({ check: true, email: 'ada@example.com' })
                cookie = sessionCookie(instance, response)
            }
            // Unused for longer than SESSION_LIFETIME, the copy itself has expired.
            ;(await holding(instance, copy).get('/whoami')).assertJson({ check: false })

            const owner = new TestApplication(instance.app, instance.clock)
            ;(await owner.post('/login', { json: { email: 'ada@example.com', password } })).assertRedirect('/home')
            ;(await owner.post('/password', { json: { password: 'a-brand-new-password' } })).assertOk()
            ;(await holding(instance, cookie).get('/whoami')).assertJson({ check: false })
        } finally {
            await instance.app.close()
        }
    })
})
