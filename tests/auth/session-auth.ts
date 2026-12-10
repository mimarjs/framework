// Session authentication against a real database: signing in and out, "remember me", password changes, the auth
// middleware, throttled sign-in and the test helpers. Run by auth.test.ts on SQLite, and by the integration database
// suite on PostgreSQL and MySQL, one suite after another on the shared test database.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { after, before, beforeEach, describe, test } from 'node:test'
import { auth } from 'mimarjs/auth'
import { Encrypter } from 'mimarjs/crypt'
import { db } from 'mimarjs/db'
import { Hasher, Password, type PasswordHash } from 'mimarjs/hash'
import { decryptCookie, rateLimit } from 'mimarjs/http'
import { log } from 'mimarjs/log'
import { schema } from 'mimarjs/schema'
import { createTestApp, TestApplication, type TestResponse } from 'mimarjs/testing'
import { application, createUsersTable, User } from './fixture.ts'

const password = 'correct-horse-battery'
const rememberCookie = 'mimar-session-remember'

/** A hasher that counts its checks and keeps the hashes it checked against. */
class CountingHasher extends Hasher {
    checks = 0
    readonly checked: string[] = []
    override check(given: Password, hashed: PasswordHash | string | null): Promise<boolean> {
        this.checks++
        this.checked.push(hashed ?? '(none)')
        return super.check(given, hashed)
    }
}

/** The cookie as the response sent it (encrypted), to hand to another browser. */
function wireCookie(response: TestResponse, name: string): string {
    const cookie = response.cookies().find((item) => item.name === name && !item.expired)
    assert.ok(cookie, `${name} is set`)
    return cookie.value
}

export function testSessionAuth(name: string, env: Record<string, string>): void {
    describe(`session authentication: ${name}`, () => {
        let instance: TestApplication
        const unit = <T>(work: () => Promise<T>) => instance.app.scope(work)
        /** A new browser: its own cookies, on the same application. */
        const browser = () => new TestApplication(instance.app, instance.clock)
        const createUser = (email: string, verified = true) =>
            unit(() =>
                User.create({
                    name: 'Ada',
                    email,
                    password: new Password(password),
                    emailVerifiedAt: verified ? Temporal.Now.instant() : null,
                }),
            )
        const reload = (user: User) => unit(async () => (await User.find(user.id)) as User)
        /** What a "remember me" cookie, as the response sent it, holds: the user's id, the token and the password digest. */
        const remembered = (cookie: string) =>
            JSON.parse(decryptCookie(instance.app.resolve(Encrypter).forPurpose('cookies'), rememberCookie, cookie)!) as [
                number,
                string,
                string,
            ]
        const signIn = async (client: TestApplication, email: string, options: { remember?: boolean; to?: string } = {}) =>
            (await client.post('/login', { form: { email, password, ...(options.remember ? { remember: 1 } : {}) } })).assertRedirect(
                options.to ?? '/home',
            )

        before(async () => {
            instance = await createTestApp(application, { env: { LOG_CHANNEL: 'null', HASH_COST: 'low', ...env } })
            await unit(createUsersTable)
        })
        beforeEach(async () => {
            instance.swap(Hasher, new Hasher('low'))
            await unit(() => db.table('auth_users').all().delete())
        })
        after(async () => {
            await unit(() => schema.dropIfExists('auth_users'))
            await instance.app.close()
        })

        describe('signing in and out', () => {
            test('the right password signs in and regenerates the session id', async () => {
                await createUser('ada@example.com')
                const client = browser()
                const before = (await client.get('/session-id')).text
                await signIn(client, 'ada@example.com')
                assert.notEqual((await client.get('/session-id')).text, before)
                await client.assertAuthenticated()
                ;(await client.get('/whoami')).assertJson({ check: true, email: 'ada@example.com' })
                ;(await client.get('/home')).assertOk().assertJson({ email: 'ada@example.com' })
            })

            test('a wrong password and an unknown address fail alike, after one hash check each', async () => {
                await createUser('ada@example.com')
                const hasher = instance.swap(Hasher, new CountingHasher('low'))
                const client = browser()
                const message = 'These credentials do not match our records.'
                const wrong = await client.post('/login', { json: { email: 'ada@example.com', password: 'not-the-password' } })
                wrong.assertUnprocessable().assertInvalid({ email: message })
                assert.equal(hasher.checks, 1)
                const unknown = await client.post('/login', { json: { email: 'nobody@example.com', password: 'not-the-password' } })
                unknown.assertUnprocessable().assertInvalid({ email: message })
                assert.equal(hasher.checks, 2)
                assert.deepEqual(unknown.json(), wrong.json())
                await client.assertGuest()
            })

            test('an account whose stored password is not a hash fails like a wrong password, checking the stand-in, reported once', async () => {
                const user = await createUser('ada@example.com')
                const logged = await unit(async () => log.fake())
                const hasher = instance.swap(Hasher, new CountingHasher('low'))
                // An IP of its own, so these failures do not count against the other tests' sign-ins.
                const client = browser().withIp('10.0.0.3')
                const message = 'These credentials do not match our records.'
                const unknown = await client.post('/login', { json: { email: 'nobody@example.com', password } })
                unknown.assertUnprocessable().assertInvalid({ email: message })
                const standIn = hasher.checked[0]
                // Empty, a placeholder, a bcrypt hash imported from another application, and the right password each time.
                const stored = ['', '!', '$2y$12$R9h/cIPz0gi.URNNX3kh2OPST9/PgBkqquzi.Ss7KIUgO2t0jWMUW', '$2y$12$R9h/cIPz0gi.URNNX3kh2O']
                for (const value of stored) {
                    await unit(() => db.table('auth_users').where('id', user.id).update({ password: value }))
                    const response = await client.post('/login', { json: { email: 'ada@example.com', password } })
                    response.assertUnprocessable().assertInvalid({ email: message })
                    assert.deepEqual(response.json(), unknown.json())
                }
                assert.equal(hasher.checks, 1 + stored.length)
                assert.deepEqual(hasher.checked, Array(1 + stored.length).fill(standIn))
                await client.assertGuest()
                const reports = logged.records.filter((record) => record.level === 'error')
                assert.equal(reports.length, 1, 'reported once for the account')
                assert.match(
                    reports[0]!.message,
                    new RegExp(`^User ${user.id} cannot sign in with a password: its stored password is not an Argon2 hash`),
                )
                assert.equal((reports[0]!.context.error as { code?: string }).code, 'E_INVALID_HASH')
            })

            test('auth.validate() returns the user the credentials name, or null, and signs nobody in', async () => {
                const user = await createUser('ada@example.com')
                const hasher = instance.swap(Hasher, new CountingHasher('low'))
                const validate = (email: string, given: string) => unit(() => auth.validate({ email, password: new Password(given) }))
                assert.equal((await validate('ada@example.com', password))?.id, user.id)
                assert.equal(await validate('ada@example.com', 'not-the-password'), null)
                assert.equal(await validate('nobody@example.com', password), null)
                await unit(() => db.table('auth_users').where('id', user.id).update({ password: '' }))
                assert.equal(await validate('ada@example.com', password), null)
                assert.equal(hasher.checks, 4)
                await assert.rejects(
                    unit(() => auth.validate({ email: 'ada@example.com', password } as never)),
                    /auth\.validate\(\) takes the password as a Password, which v\.password\(\) gives: auth\.validate\(\{ email, password \}\)\./,
                )
                await browser().assertGuest()
            })

            test('a hash made at an older cost is rehashed on sign-in', async () => {
                const user = await createUser('ada@example.com')
                instance.swap(Hasher, new Hasher('standard'))
                await signIn(browser(), 'ada@example.com')
                const stored = (await reload(user)).password!
                assert.notEqual(stored, user.password)
                assert.equal(new Hasher('standard').needsRehash(stored), false)
                assert.equal(await new Hasher('standard').check(new Password(password), stored), true)
            })

            test('the hash is kept when its cost is current', async () => {
                const user = await createUser('ada@example.com')
                await signIn(browser(), 'ada@example.com')
                assert.equal((await reload(user)).password, user.password)
            })

            test('signing out regenerates the session id and makes the client a guest', async () => {
                await createUser('ada@example.com')
                const client = browser()
                await signIn(client, 'ada@example.com')
                const before = (await client.get('/session-id')).text
                ;(await client.post('/logout')).assertRedirect('/')
                await client.assertGuest()
                assert.notEqual((await client.get('/session-id')).text, before)
                ;(await client.get('/whoami')).assertJson({ id: null, check: false, email: null })
            })

            test('a session whose user is gone is signed out', async () => {
                const user = await createUser('ada@example.com')
                const client = browser()
                await signIn(client, 'ada@example.com')
                await unit(() => db.table('auth_users').where('id', user.id).delete())
                ;(await client.get('/whoami')).assertJson({ check: false })
                await client.assertGuest()
            })

            test('sign-in attempts are throttled per address and IP, and a success clears the count', async () => {
                await createUser('ada@example.com')
                const client = browser()
                const fail = () => client.post('/login', { json: { email: 'ada@example.com', password: 'not-the-password' } })
                for (let attempt = 0; attempt < 4; attempt++) (await fail()).assertUnprocessable()
                await signIn(client, 'ada@example.com')
                await client.post('/logout')
                for (let attempt = 0; attempt < 5; attempt++) (await fail()).assertUnprocessable()
                ;(await fail()).assertTooManyRequests().assertHeader('retry-after')
                // Another IP has its own count.
                ;(
                    await browser()
                        .withIp('10.0.0.2')
                        .post('/login', { json: { email: 'ada@example.com', password } })
                ).assertRedirect()
                await unit(() => rateLimit.clear('login:ada@example.com|127.0.0.1'))
            })
        })

        describe('remember me', () => {
            test('the cookie signs the user in again once the session is gone, with a new session id', async () => {
                const user = await createUser('ada@example.com')
                const login = await signIn(browser(), 'ada@example.com', { remember: true })
                login.assertCookie(rememberCookie)
                const cookie = wireCookie(login, rememberCookie)
                const token = (await reload(user)).rememberToken
                // The table keeps the SHA-256 of the token the cookie holds.
                const [, raw] = remembered(cookie)
                assert.equal(raw.length, 60)
                assert.equal(token, createHash('sha256').update(raw).digest('hex'))

                // A browser that kept only the remember cookie.
                const later = browser().withUnencryptedCookie(rememberCookie, cookie)
                ;(await later.get('/whoami')).assertJson({ check: true, email: 'ada@example.com' })
                await later.assertAuthenticated(await reload(user))
                assert.equal((await reload(user)).rememberToken, token, 'signing in from the cookie keeps the token')
            })

            test('the token as the table keeps it signs nobody in', async () => {
                const user = await createUser('ada@example.com')
                const [id, , digest] = remembered(
                    wireCookie(await signIn(browser(), 'ada@example.com', { remember: true }), rememberCookie),
                )
                const stored = (await reload(user)).rememberToken
                const forged = browser().withCookie(rememberCookie, JSON.stringify([id, stored, digest]))
                ;(await forged.get('/whoami')).assertJson({ check: false }).assertCookieExpired(rememberCookie)
            })

            test('signing in with "remember me" gives a new token, which ends the earlier cookies', async () => {
                const user = await createUser('ada@example.com')
                const laptop = wireCookie(await signIn(browser(), 'ada@example.com', { remember: true }), rememberCookie)
                const token = (await reload(user)).rememberToken
                const phone = wireCookie(await signIn(browser(), 'ada@example.com', { remember: true }), rememberCookie)
                assert.notEqual((await reload(user)).rememberToken, token)
                ;(await browser().withUnencryptedCookie(rememberCookie, laptop).get('/whoami')).assertJson({ check: false })
                ;(await browser().withUnencryptedCookie(rememberCookie, phone).get('/whoami')).assertJson({ check: true })
            })

            test('signing in from the cookie gives a session someone else planted a new id', async () => {
                await createUser('ada@example.com')
                const cookie = wireCookie(await signIn(browser(), 'ada@example.com', { remember: true }), rememberCookie)
                // A session started before sign-in, whose id another person may know.
                const client = browser()
                const planted = (await client.get('/session-id')).text
                const remembered = client.withUnencryptedCookie(rememberCookie, cookie)
                const after = (await remembered.get('/session-id')).text
                assert.notEqual(after, planted)
                ;(await remembered.get('/whoami')).assertJson({ check: true, email: 'ada@example.com' })
                assert.equal((await remembered.get('/session-id')).text, after)
            })

            test('the cookie lasts AUTH_REMEMBER_LIFETIME and is HttpOnly', async () => {
                await createUser('ada@example.com')
                const login = await signIn(browser(), 'ada@example.com', { remember: true })
                const cookie = login.cookies().find((item) => item.name === rememberCookie)
                assert.equal(cookie?.attributes['max-age'], String(400 * 24 * 60 * 60))
                assert.equal(cookie?.attributes.httponly, true)
                assert.equal(cookie?.attributes.samesite, 'Lax')
            })

            test('signing out rotates the token, so the old cookie signs nobody in', async () => {
                const user = await createUser('ada@example.com')
                const client = browser()
                const login = await signIn(client, 'ada@example.com', { remember: true })
                const cookie = wireCookie(login, rememberCookie)
                const token = (await reload(user)).rememberToken
                ;(await client.post('/logout')).assertCookieExpired(rememberCookie)
                assert.notEqual((await reload(user)).rememberToken, token)
                const stale = await browser().withUnencryptedCookie(rememberCookie, cookie).get('/whoami')
                stale.assertJson({ check: false }).assertCookieExpired(rememberCookie)
            })

            test('a tampered cookie is cleared and signs nobody in', async () => {
                const user = await createUser('ada@example.com')
                await signIn(browser(), 'ada@example.com', { remember: true })
                const forged = browser().withCookie(rememberCookie, JSON.stringify([user.id, 'x'.repeat(60), 'digest']))
                ;(await forged.get('/whoami')).assertJson({ check: false }).assertCookieExpired(rememberCookie)
                const garbage = browser().withCookie(rememberCookie, 'not json')
                ;(await garbage.get('/whoami')).assertJson({ check: false }).assertCookieExpired(rememberCookie)
            })
        })

        describe('a user without a password', () => {
            const createSocialUser = (email: string) =>
                unit(() => User.create({ name: 'Ada', email, password: null, emailVerifiedAt: Temporal.Now.instant() }))

            test('signs in another way, such as social login, and stays signed in, with a remember cookie too', async () => {
                await createSocialUser('ada@example.com')
                const client = browser()
                const response = await client.post('/login/social', { json: { email: 'ada@example.com', remember: true } })
                response.assertRedirect('/home')
                ;(await client.get('/home')).assertOk().assertJson({ email: 'ada@example.com' })
                const cookie = wireCookie(response, rememberCookie)
                ;(await browser().withUnencryptedCookie(rememberCookie, cookie).get('/whoami')).assertJson({ check: true })
            })

            test('cannot sign in with a password: it fails like a wrong one, checking the stand-in, and nothing is reported', async () => {
                await createSocialUser('ada@example.com')
                const logged = await unit(async () => log.fake())
                const hasher = instance.swap(Hasher, new CountingHasher('low'))
                const client = browser().withIp('10.0.0.4')
                const message = 'These credentials do not match our records.'
                const unknown = await client.post('/login', { json: { email: 'nobody@example.com', password } })
                unknown.assertUnprocessable().assertInvalid({ email: message })
                const response = await client.post('/login', { json: { email: 'ada@example.com', password: '' } })
                response.assertUnprocessable()
                const guessed = await client.post('/login', { json: { email: 'ada@example.com', password } })
                guessed.assertUnprocessable().assertInvalid({ email: message })
                assert.deepEqual(guessed.json(), unknown.json())
                assert.equal(hasher.checks, 2)
                assert.deepEqual(hasher.checked, [hasher.checked[0], hasher.checked[0]])
                await client.assertGuest()
                logged.assertNotLogged('error', /cannot sign in/)
            })

            test('setting a password signs out its other sessions', async () => {
                const user = await createSocialUser('ada@example.com')
                const laptop = browser()
                const phone = browser()
                for (const client of [laptop, phone]) {
                    ;(await client.post('/login/social', { json: { email: 'ada@example.com' } })).assertRedirect('/home')
                }
                ;(await laptop.post('/password', { json: { password: 'a-brand-new-password' } })).assertOk()
                assert.equal(await new Hasher('low').check(new Password('a-brand-new-password'), (await reload(user)).password), true)
                ;(await laptop.get('/whoami')).assertJson({ check: true })
                ;(await phone.get('/whoami')).assertJson({ check: false })
            })
        })

        describe('changing the password', () => {
            test('signs out every other session and remember cookie, and keeps this device signed in', async () => {
                const user = await createUser('ada@example.com')
                const laptop = browser()
                const phone = browser()
                const tablet = browser()
                await signIn(laptop, 'ada@example.com', { remember: true })
                await signIn(phone, 'ada@example.com')
                const phoneLogin = await signIn(tablet, 'ada@example.com', { remember: true })
                const tabletCookie = wireCookie(phoneLogin, rememberCookie)

                const changed = await laptop.post('/password', { json: { password: 'a-brand-new-password' } })
                changed.assertOk().assertCookie(rememberCookie)
                assert.equal(await new Hasher('low').check(new Password('a-brand-new-password'), (await reload(user)).password), true)

                ;(await laptop.get('/whoami')).assertJson({ check: true })
                ;(await phone.get('/whoami')).assertJson({ check: false })
                await phone.assertGuest()
                // The tablet's session and its remember cookie both stopped working.
                ;(await tablet.get('/whoami')).assertJson({ check: false })
                const restored = await browser().withUnencryptedCookie(rememberCookie, tabletCookie).get('/whoami')
                restored.assertJson({ check: false }).assertCookieExpired(rememberCookie)
                // The laptop's new remember cookie works on its own.
                const laptopCookie = wireCookie(changed, rememberCookie)
                ;(await browser().withUnencryptedCookie(rememberCookie, laptopCookie).get('/whoami')).assertJson({ check: true })
            })

            test('logoutOtherDevices() checks the current password, then ends the other sessions', async () => {
                await createUser('ada@example.com')
                const laptop = browser()
                const phone = browser()
                await signIn(laptop, 'ada@example.com')
                await signIn(phone, 'ada@example.com')
                ;(await laptop.post('/logout-other-devices', { json: { password: 'not-the-password' } }))
                    .assertUnprocessable()
                    .assertInvalid({ password: 'The password is incorrect.' })
                ;(await phone.get('/whoami')).assertJson({ check: true })
                ;(await laptop.post('/logout-other-devices', { json: { password } })).assertOk()
                ;(await laptop.get('/whoami')).assertJson({ check: true })
                ;(await phone.get('/whoami')).assertJson({ check: false })
                // The password itself still works.
                await signIn(browser(), 'ada@example.com')
            })

            test('logoutOtherDevices() takes no password for an account whose stored one is not a hash', async () => {
                const user = await createUser('ada@example.com')
                await unit(() => db.table('auth_users').where('id', user.id).update({ password: '' }))
                ;(await instance.actingAs(await reload(user)).post('/logout-other-devices', { json: { password } }))
                    .assertUnprocessable()
                    .assertInvalid({ password: 'The password is incorrect.' })
                assert.equal((await reload(user)).password, '')
            })
        })

        describe('middleware', () => {
            test('authenticate() sends a browser to the login page and back to where it was going', async () => {
                await createUser('ada@example.com')
                const client = browser()
                ;(await client.get('/dashboard?tab=posts')).assertRedirect('/login').assertSessionHas('_intended', '/dashboard?tab=posts')
                await signIn(client, 'ada@example.com', { to: '/dashboard?tab=posts' })
                ;(await client.get('/dashboard')).assertOk()
            })

            test('redirectIntended() goes only to a path on this site, else to the home page', async () => {
                await createUser('ada@example.com')
                for (const intended of ['//evil.example/x', '/\\evil.example/x', 'https://evil.example/x', 'dashboard']) {
                    await signIn(browser().withSession({ _intended: intended }), 'ada@example.com', { to: '/home' })
                }
                await signIn(browser().withSession({ _intended: '/dashboard?tab=posts' }), 'ada@example.com', {
                    to: '/dashboard?tab=posts',
                })
            })

            test('authenticate() answers a JSON client with 401', async () => {
                const response = await browser().get('/home', { headers: { accept: 'application/json' } })
                response.assertUnauthorized().assertJson({ message: 'Unauthenticated.' })
                response.assertSessionMissing('_intended')
            })

            test('guest() sends a signed-in user home', async () => {
                await createUser('ada@example.com')
                const client = browser()
                ;(await client.get('/login')).assertOk()
                await signIn(client, 'ada@example.com')
                ;(await client.get('/login')).assertRedirect('/home')
            })

            test('verified() lets verified users through and shows the others the notice', async () => {
                await createUser('ada@example.com')
                await createUser('grace@example.com', false)
                const verified = browser()
                await signIn(verified, 'ada@example.com')
                ;(await verified.get('/dashboard')).assertOk()
                const unverified = browser()
                await signIn(unverified, 'grace@example.com')
                ;(await unverified.get('/dashboard')).assertRedirect('/verify-email')
                ;(await unverified.get('/dashboard', { headers: { accept: 'application/json' } }))
                    .assertForbidden()
                    .assertJson({ message: 'Your email address is not verified.' })
                ;(await browser().get('/dashboard')).assertRedirect('/login')
            })

            test('authVia() signs a request in from its bearer token', async () => {
                await createUser('api@example.com')
                ;(await browser().get('/api/me')).assertUnauthorized()
                ;(await browser().withToken('bad-token').get('/api/me')).assertUnauthorized().assertJson({ message: 'Unauthenticated.' })
                ;(await browser().withToken('good-token').get('/api/me')).assertOk().assertJson({ email: 'api@example.com' })
                ;(await browser().withToken('good-token').get('/api/whoami')).assertJson({ check: false })
            })
        })

        describe('password confirmation', () => {
            test('confirmPassword() sends an unconfirmed user to the page, and back to what they asked for once confirmed', async () => {
                await createUser('ada@example.com')
                const client = browser()
                await signIn(client, 'ada@example.com')
                ;(await client.get('/sensitive?tab=keys')).assertRedirect('/confirm-password')
                const wrong = await client.post('/confirm-password', { json: { password: 'not-the-password' } })
                wrong.assertUnprocessable().assertInvalid({ password: 'The provided password is incorrect.' })
                ;(await client.post('/confirm-password', { form: { password } })).assertRedirect('/sensitive?tab=keys')
                ;(await client.get('/sensitive')).assertOk().assertSee('sensitive')
                ;(await client.post('/sensitive')).assertOk().assertSee('changed')
            })

            test('a confirmation lasts AUTH_PASSWORD_TIMEOUT, three hours by default', async () => {
                await createUser('ada@example.com')
                const client = browser()
                await signIn(client, 'ada@example.com')
                ;(await client.post('/confirm-password', { form: { password } })).assertRedirect('/home')
                // Two steps, each within the session's own lifetime of inactivity.
                instance.clock.travel('100 minutes')
                ;(await client.get('/sensitive')).assertOk()
                instance.clock.travel('79 minutes')
                ;(await client.get('/sensitive')).assertOk()
                instance.clock.travel('1 minute')
                ;(await client.get('/sensitive')).assertRedirect('/confirm-password')
                instance.clock.travel(Temporal.Duration.from({ minutes: -180 }))
            })

            test('a JSON client gets 423, a POST is sent to the page without being remembered, a guest is sent to sign in', async () => {
                await createUser('ada@example.com')
                const client = browser()
                await signIn(client, 'ada@example.com')
                ;(await client.get('/sensitive', { headers: { accept: 'application/json' } }))
                    .assertStatus(423)
                    .assertJson({ message: 'Password confirmation required.' })
                ;(await client.post('/sensitive')).assertRedirect('/confirm-password')
                ;(await client.post('/confirm-password', { form: { password } })).assertRedirect('/home')
                ;(await browser().get('/sensitive')).assertRedirect('/login')
                const user = await createUser('api@example.com')
                ;(await instance.actingAs(user).get('/api/sensitive'))
                    .assertStatus(423)
                    .assertJson({ message: 'Password confirmation required.' })
            })

            test('a user without a password cannot confirm one, after the same single hash check', async () => {
                await unit(() => User.create({ name: 'Ada', email: 'social@example.com', password: null }))
                const client = browser()
                ;(await client.post('/login/social', { form: { email: 'social@example.com' } })).assertRedirect('/home')
                const hasher = instance.swap(Hasher, new CountingHasher('low'))
                const response = await client.post('/confirm-password', { json: { password: 'anything-at-all' } })
                response.assertUnprocessable().assertInvalid({ password: 'The provided password is incorrect.' })
                assert.equal(hasher.checks, 1)
                ;(await client.get('/sensitive')).assertRedirect('/confirm-password')
            })
        })

        describe('test helpers', () => {
            test('actingAs() signs every request in, on web and API routes, without the session', async () => {
                const user = await createUser('ada@example.com')
                const client = instance.actingAs(user)
                ;(await client.get('/home')).assertOk().assertJson({ email: 'ada@example.com' })
                ;(await client.get('/api/me')).assertOk().assertJson({ email: 'ada@example.com' })
                await client.assertAuthenticated(user)
                await browser().assertGuest()
            })

            test('assertAuthenticated() names the user it found', async () => {
                const ada = await createUser('ada@example.com')
                const grace = await createUser('grace@example.com')
                const client = browser()
                await signIn(client, 'ada@example.com')
                await client.assertAuthenticated(ada)
                await assert.rejects(client.assertAuthenticated(grace), /Expected to be signed in as the user with id/)
                await assert.rejects(client.assertGuest(), /Expected a guest/)
                await assert.rejects(browser().assertAuthenticated(), /Expected a signed-in user, but the client is a guest/)
            })

            test('asUser() runs code signed in, outside a request', async () => {
                const user = await createUser('ada@example.com')
                assert.equal(await instance.asUser(user, () => auth.user()?.email), 'ada@example.com')
                assert.equal(await instance.asUser(user, () => auth.id()), user.id)
                assert.equal(await unit(async () => auth.check()), false)
            })
        })
    })
}
