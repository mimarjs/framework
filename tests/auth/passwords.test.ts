// Password reset on SQLite: the link, the same answer for every address, single-use and expiring tokens, the throttle,
// signing out other devices, and the application's own mailable.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { type Application, StartupError } from 'mimarjs'
import { passwords } from 'mimarjs/auth'
import { MemoryCacheStore } from 'mimarjs/cache'
import { generateKey } from 'mimarjs/crypt'
import { Hasher, Password } from 'mimarjs/hash'
import { log } from 'mimarjs/log'
import { defineMail, type MailFake, mail, ResetPasswordMail } from 'mimarjs/mail'
import { createTestApp, TestApplication, type TestOverrides } from 'mimarjs/testing'
import { TestClock } from 'mimarjs/time'
import { html } from 'mimarjs/view'
import { setup } from '../fixtures/app/bootstrap.ts'
import { application, createUsersTable, home, showLogin, showResetPassword, User, verificationNotice, web } from './fixture.ts'

const password = 'correct-horse-battery'
const env = { DB_CONNECTION: 'sqlite', DB_DATABASE: ':memory:', LOG_CHANNEL: 'null', HASH_COST: 'low', APP_URL: 'https://shop.test' }

interface Started {
    readonly app: TestApplication
    readonly sent: MailFake
    readonly user: User
}

async function start(overrides: TestOverrides, app: Application, fake: boolean): Promise<Started> {
    const instance = await createTestApp(app, { ...overrides, env: { ...env, ...overrides.env } })
    instance.swap(Hasher, new Hasher('low'))
    instance.clock.freeze(Temporal.Instant.from('2026-12-05T10:00:00.250Z'))
    const user = await instance.app.scope(async () => {
        await createUsersTable()
        return User.create({ name: 'Ada', email: 'ada@example.com', password: new Password(password), emailVerifiedAt: null })
    })
    const sent = fake ? await instance.app.scope(async () => mail.fake()) : (null as never)
    return { app: instance, sent, user }
}

async function withApp(
    body: (started: Started) => Promise<void>,
    overrides: TestOverrides = {},
    app: Application = application,
    fake = true,
): Promise<void> {
    const started = await start(overrides, app, fake)
    try {
        await body(started)
    } finally {
        await started.app.app.close()
    }
}

/** Asks for a link, and returns the token the mail carried. */
async function requestLink(app: TestApplication, sent: MailFake, email = 'ada@example.com'): Promise<string> {
    ;(await app.post('/forgot-password', { json: { email } })).assertOk()
    const message = sent.sent(ResetPasswordMail).at(-1)
    assert.ok(message !== undefined, 'a reset mail was sent')
    return message.data.token
}

function resetWith(app: TestApplication, token: string, email = 'ada@example.com', newPassword = 'a-brand-new-password') {
    return app.post('/reset-password', { json: { token, email, password: newPassword } })
}

/** Another browser on the same application: its own cookies. */
function browser(app: TestApplication): TestApplication {
    return new TestApplication(app.app, app.clock)
}

async function signsIn(app: TestApplication, email: string, given: string): Promise<boolean> {
    const response = await app.post('/login', { json: { email, password: given } })
    return response.status === 303 && response.header('location') === '/home'
}

describe('password reset', () => {
    test('the link goes to the reset page on APP_URL, with the token and the address', async () => {
        await withApp(async ({ app, sent }) => {
            const token = await requestLink(app.withHeaders({ host: 'evil.example' }), sent)
            assert.match(token, /^[A-Za-z0-9_-]{43}$/)
            sent.assertSentTimes(ResetPasswordMail, 1)
            const [message] = sent.sent(ResetPasswordMail)
            assert.ok(message !== undefined)
            const url = `https://shop.test/reset-password/${token}?email=ada%40example.com`
            assert.deepEqual(message.data, { url, token, email: 'ada@example.com', name: 'Ada', minutes: 60 })
            assert.ok(message.hasTo('ada@example.com'))
            assert.equal(message.subject, 'Reset Password Notification')
            assert.match(message.html, new RegExp(`href="${url.replace(/[.?]/g, '\\$&')}"`))
            assert.match(message.text, /^Hello Ada!$/m)
            assert.ok(message.text.includes(`Reset Password (${url})`))
            assert.match(message.text, /This password reset link will expire in 60 minutes\./)
            ;(await app.get(new URL(url).pathname + new URL(url).search)).assertOk().assertJson({ valid: true })
        })
    })

    test('an unknown address gets the same answer, and no mail', async () => {
        await withApp(async ({ app, sent }) => {
            const unknown = await app.post('/forgot-password', { json: { email: 'nobody@example.com' } })
            const known = await app.post('/forgot-password', { json: { email: 'ada@example.com' } })
            unknown.assertOk()
            assert.deepEqual(unknown.json(), known.json())
            assert.deepEqual(
                sent.messages.map((message) => message.to[0]?.address),
                ['ada@example.com'],
            )
        })
    })

    test('the mail goes out after the response: a failing transport does not change the answer', async () => {
        const register: TestOverrides['register'] = (registrar) =>
            registrar.mail().extend('broken', () => ({
                send: async () => {
                    throw new Error('connection refused')
                },
            }))
        await withApp(
            async ({ app }) => {
                const logged = await app.app.scope(async () => log.fake())
                const known = await app.post('/forgot-password', { json: { email: 'ada@example.com' } })
                const unknown = await app.post('/forgot-password', { json: { email: 'nobody@example.com' } })
                known.assertOk()
                assert.deepEqual(known.json(), unknown.json())
                logged.assertLogged('error', /The broken mail transport could not send the message: connection refused/)
            },
            { env: { MAIL_MAILER: 'broken' }, register },
            application,
            false,
        )
    })

    test('the token resets the password once, and signs the user out on other devices', async () => {
        await withApp(async ({ app, sent }) => {
            const other = browser(app)
            assert.ok(await signsIn(other, 'ada@example.com', password))
            ;(await other.get('/whoami')).assertJson({ check: true })
            const token = await requestLink(app, sent)
            ;(await resetWith(app, token)).assertOk().assertJson({ reset: 'ada@example.com' })
            assert.ok(await signsIn(app, 'ada@example.com', 'a-brand-new-password'))
            assert.equal(await signsIn(browser(app), 'ada@example.com', password), false)
            ;(await other.get('/whoami')).assertJson({ check: false })
            ;(await resetWith(browser(app), token, 'ada@example.com', 'yet-another-password'))
                .assertUnprocessable()
                .assertInvalid({ email: 'This password reset token is invalid.' })
        })
    })

    test('changing the password from the profile, or signing out other devices, ends the reset link', async () => {
        await withApp(async ({ app, sent }) => {
            const invalid = { email: 'This password reset token is invalid.' }
            const first = await requestLink(app, sent)
            assert.ok(await signsIn(app, 'ada@example.com', password))
            ;(await app.post('/password', { json: { password: 'changed-on-the-profile' } })).assertOk()
            ;(await resetWith(browser(app), first)).assertUnprocessable().assertInvalid(invalid)
            assert.ok(await signsIn(browser(app), 'ada@example.com', 'changed-on-the-profile'))

            app.travel('61 seconds')
            const second = await requestLink(browser(app), sent)
            ;(await app.post('/logout-other-devices', { json: { password: 'changed-on-the-profile' } })).assertOk()
            ;(await resetWith(browser(app), second)).assertUnprocessable().assertInvalid(invalid)
            assert.ok(await signsIn(browser(app), 'ada@example.com', 'changed-on-the-profile'))
        })
    })

    test('of two resets with one token at the same moment, one succeeds', async () => {
        await withApp(async ({ app, sent }) => {
            const token = await requestLink(app, sent)
            const answers = await Promise.all([
                resetWith(app, token, 'ada@example.com', 'first-new-password'),
                resetWith(browser(app), token, 'ada@example.com', 'second-new-password'),
            ])
            assert.deepEqual(answers.map((answer) => answer.status).sort(), [200, 422])
            const winner = answers[0]!.status === 200 ? 'first-new-password' : 'second-new-password'
            assert.ok(await signsIn(app, 'ada@example.com', winner))
        })
    })

    test('a wrong, altered or expired token, or an unknown address, fails with the same message', async () => {
        await withApp(async ({ app, sent }) => {
            const token = await requestLink(app, sent)
            const message = { email: 'This password reset token is invalid.' }
            const altered = `${token.slice(0, -1)}${token.endsWith('A') ? 'B' : 'A'}`
            ;(await resetWith(app, altered)).assertUnprocessable().assertInvalid(message)
            ;(await resetWith(app, 'not-a-token')).assertUnprocessable().assertInvalid(message)
            ;(await resetWith(app, token, 'nobody@example.com')).assertUnprocessable().assertInvalid(message)
            const answers = await Promise.all([resetWith(app, altered), resetWith(app, token, 'nobody@example.com')])
            assert.deepEqual(answers[0].json(), answers[1].json())
            app.travel('61 minutes')
            ;(await resetWith(app, token)).assertUnprocessable().assertInvalid(message)
            ;(await app.get(`/reset-password/${token}?email=ada%40example.com`)).assertJson({ valid: false })
        })
    })

    test('a token works until it expires', async () => {
        await withApp(async ({ app, sent }) => {
            const token = await requestLink(app, sent)
            app.travel('59 minutes')
            ;(await app.get(`/reset-password/${token}?email=ada%40example.com`)).assertJson({ valid: true })
            ;(await resetWith(app, token)).assertOk()
        })
    })

    test("a token's age is checked on the application's clock, even when the cache keeps it longer", async () => {
        // A store that expires entries by a clock of its own, as Redis does: travelling in the test does not move it.
        const own = new TestClock()
        own.freeze(Temporal.Instant.from('2026-12-05T10:00:00.250Z'))
        const register: TestOverrides['register'] = (registrar) => registrar.cache().extend('own-clock', () => new MemoryCacheStore(own))
        await withApp(
            async ({ app, sent }) => {
                const token = await requestLink(app, sent)
                app.travel('59 minutes')
                ;(await app.get(`/reset-password/${token}?email=ada%40example.com`)).assertJson({ valid: true })
                app.travel('2 minutes')
                ;(await app.get(`/reset-password/${token}?email=ada%40example.com`)).assertJson({ valid: false })
                ;(await resetWith(app, token)).assertUnprocessable().assertInvalid({ email: 'This password reset token is invalid.' })
            },
            { env: { CACHE_STORE: 'own-clock' }, register },
        )
    })

    test('before it resolves, a known and an unknown address do the same cache work; the token is kept with the mail, after', async () => {
        const operations: string[] = []
        class RecordingStore extends MemoryCacheStore {
            override get(key: string) {
                operations.push('get')
                return super.get(key)
            }
            override put(key: string, value: string, ttl: number | null) {
                operations.push('put')
                return super.put(key, value, ttl)
            }
            override add(key: string, value: string, ttl: number | null) {
                operations.push('add')
                return super.add(key, value, ttl)
            }
            override increment(key: string, by: number) {
                operations.push('increment')
                return super.increment(key, by)
            }
            override forget(key: string) {
                operations.push('forget')
                return super.forget(key)
            }
        }
        const register: TestOverrides['register'] = (registrar) =>
            registrar.cache().extend('recording', (context) => new RecordingStore(context.clock))
        await withApp(
            async ({ app, sent }) => {
                const send = async (email: string) => {
                    const before = await app.app.scope(async () => {
                        await passwords.sendResetLink(email, showResetPassword)
                        return operations.splice(0)
                    })
                    return { before, after: operations.splice(0) }
                }
                const known = await send('ada@example.com')
                const unknown = await send('nobody@example.com')
                assert.deepEqual(known.before, unknown.before)
                assert.deepEqual(known.after, ['add', 'put'])
                assert.deepEqual(unknown.after, [])
                sent.assertSentTimes(ResetPasswordMail, 1)
            },
            { env: { CACHE_STORE: 'recording' }, register },
        )
    })

    test('one link a minute per address; a new link replaces the last', async () => {
        await withApp(async ({ app, sent }) => {
            const first = await requestLink(app, sent)
            ;(await app.post('/forgot-password', { json: { email: 'ada@example.com' } })).assertOk()
            sent.assertSentTimes(ResetPasswordMail, 1)
            app.travel('61 seconds')
            const second = await requestLink(app, sent)
            sent.assertSentTimes(ResetPasswordMail, 2)
            assert.notEqual(first, second)
            ;(await resetWith(app, first)).assertUnprocessable()
            ;(await resetWith(app, second)).assertOk()
        })
    })

    test('with CACHE_STORE=null, reset links still work, kept in memory', async () => {
        await withApp(
            async ({ app, sent }) => {
                const token = await requestLink(app, sent)
                ;(await app.post('/forgot-password', { json: { email: 'ada@example.com' } })).assertOk()
                sent.assertSentTimes(ResetPasswordMail, 1)
                ;(await resetWith(app, token)).assertOk()
            },
            { env: { CACHE_STORE: 'null' } },
        )
    })

    test('AUTH_RESET_EXPIRES sets how long a link works, and the mail says so', async () => {
        await withApp(
            async ({ app, sent }) => {
                const token = await requestLink(app, sent)
                assert.equal(sent.sent(ResetPasswordMail)[0]?.data.minutes, 15)
                app.travel('16 minutes')
                ;(await resetWith(app, token)).assertUnprocessable()
            },
            { env: { AUTH_RESET_EXPIRES: '15 minutes' } },
        )
    })

    test("auth.mail() sends the application's own reset mail", async () => {
        const ResetYourPassword = defineMail({
            subject: 'Your reset link',
            view: (data: { url: string; name: string | null }) => html`<p>Hi ${data.name}, <a href="${data.url}">reset</a>.</p>`,
        })
        const custom = setup
            .withRouting((routing) => routing.web(web))
            .withAuth((auth) => {
                auth.session(User)
                auth.pages({ login: showLogin, home, verificationNotice })
                auth.mail({ reset: ResetYourPassword })
            })
            .create()
        await withApp(
            async ({ app, sent }) => {
                ;(await app.post('/forgot-password', { json: { email: 'ada@example.com' } })).assertOk()
                sent.assertNotSent(ResetPasswordMail)
                const [message] = sent.sent(ResetYourPassword)
                assert.ok(message !== undefined)
                assert.match(
                    message.text,
                    /^Hi Ada, reset \(https:\/\/shop\.test\/reset-password\/[\w-]{43}\?email=ada%40example\.com\)\.$/,
                )
            },
            {},
            custom,
        )
    })

    test('auth.mail() takes mailables for reset and verify only', async () => {
        const app = setup
            .withAuth((auth) => {
                auth.session(User)
                auth.mail({ reset: { with: () => ({}) } })
                auth.mail({ verify: 'verify-email' as never, welcome: defineMail({ subject: 'Hi', view: () => html`` }) } as never)
            })
            .create()
            .fresh({ env: { APP_KEY: generateKey(), LOG_CHANNEL: 'null' } })
        await assert.rejects(app.boot(), (error: unknown) => {
            assert.ok(error instanceof StartupError)
            assert.deepEqual(
                error.problems.filter((problem) => problem.code === 'E_AUTH_SETUP').map((problem) => problem.message),
                [
                    'auth.mail() replaces the reset and verify mails, not welcome.',
                    'auth.mail() takes mailables made with defineMail(): verify is not. Write auth.mail({ reset: ResetYourPassword }).',
                    'auth.mail(): the reset mail is not a mailable. Make it with defineMail() from mimarjs/mail.',
                ],
            )
            return true
        })
    })
})
