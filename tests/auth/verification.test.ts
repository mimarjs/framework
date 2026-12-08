// Email verification on SQLite: the signed link, verifying, guests sent to sign in first, altered and expired links,
// another user's link, a changed address, and the resend throttle.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { describe, test } from 'node:test'
import { InvalidVerificationLinkError, verification } from 'mimarjs/auth'
import { Hasher, Password } from 'mimarjs/hash'
import { InvalidSignatureError, signUrl } from 'mimarjs/http'
import { type MailFake, mail, VerifyEmailMail } from 'mimarjs/mail'
import { createTestApp, TestApplication } from 'mimarjs/testing'
import { application, createUsersTable, User, verifyEmail } from './fixture.ts'

const password = 'correct-horse-battery'
const env = { DB_CONNECTION: 'sqlite', DB_DATABASE: ':memory:', LOG_CHANNEL: 'null', HASH_COST: 'low', APP_URL: 'https://shop.test' }

interface Started {
    readonly app: TestApplication
    readonly sent: MailFake
    readonly ada: User
    readonly grace: User
}

async function withApp(body: (started: Started) => Promise<void>, extra: Record<string, string> = {}): Promise<void> {
    const app = await createTestApp(application, { env: { ...env, ...extra } })
    app.swap(Hasher, new Hasher('low'))
    // A frozen clock: the times the tests compare are exact.
    app.clock.freeze(Temporal.Instant.from('2026-12-05T10:00:00.250Z'))
    try {
        const [ada, grace] = await app.app.scope(async () => {
            await createUsersTable()
            const create = (name: string, email: string) =>
                User.create({ name, email, password: new Password(password), emailVerifiedAt: null })
            return [await create('Ada', 'ada@example.com'), await create('Grace', 'grace@example.com')] as const
        })
        const sent = await app.app.scope(async () => mail.fake())
        await body({ app, sent, ada, grace })
    } finally {
        await app.app.close()
    }
}

/** The path and query of the link in the last verification mail. */
function lastLink(sent: MailFake): string {
    const message = sent.sent(VerifyEmailMail).at(-1)
    assert.ok(message !== undefined, 'a verification mail was sent')
    const url = new URL(message.data.url)
    return `${url.pathname}${url.search}`
}

async function signIn(client: TestApplication, email: string): Promise<void> {
    ;(await client.post('/login', { json: { email, password } })).assertRedirect()
}

const reload = (app: TestApplication, user: User) => app.app.scope(async () => (await User.find(user.id)) as User)

describe('email verification', () => {
    test('the link is signed, on APP_URL, and holds the id and a hash of the address', async () => {
        await withApp(async ({ app, sent, ada }) => {
            await signIn(app, 'ada@example.com')
            ;(await app.withHeaders({ host: 'evil.example' }).post('/email/verification-notification'))
                .assertOk()
                .assertJson({ sent: true })
            const [message] = sent.sent(VerifyEmailMail)
            assert.ok(message !== undefined)
            assert.ok(message.hasTo('ada@example.com'))
            assert.equal(message.subject, 'Verify Email Address')
            const url = new URL(message.data.url)
            assert.equal(url.origin, 'https://shop.test')
            const hash = (await import('node:crypto')).createHash('sha256').update('ada@example.com').digest('hex')
            assert.equal(url.pathname, `/verify-email/${ada.id}/${hash}`)
            assert.deepEqual([...url.searchParams.keys()], ['expires', 'signature'])
            assert.equal(Number(url.searchParams.get('expires')), Math.floor(app.clock.now().epochMilliseconds / 1000) + 3600)
            assert.deepEqual({ ...message.data, url: '' }, { url: '', email: 'ada@example.com', name: 'Ada', minutes: 60 })
            assert.ok(message.text.includes(`Verify Email Address (${message.data.url})`))
            assert.match(message.text, /This verification link will expire in 60 minutes\./)
        })
    })

    test('opening the link verifies the address, once and for all, and goes back to the page asked for', async () => {
        await withApp(async ({ app, sent, ada }) => {
            await signIn(app, 'ada@example.com')
            ;(await app.get('/dashboard?tab=posts')).assertRedirect('/verify-email')
            await app.post('/email/verification-notification')
            const link = lastLink(sent)
            ;(await app.get(link)).assertRedirect('/dashboard?tab=posts')
            const verified = (await reload(app, ada)).emailVerifiedAt
            assert.ok(verified !== null)
            assert.equal(verified.epochMilliseconds, app.clock.now().epochMilliseconds)
            ;(await app.get('/dashboard')).assertOk()
            app.travel('5 minutes')
            ;(await app.get(link)).assertRedirect('/home')
            assert.equal((await reload(app, ada)).emailVerifiedAt?.epochMilliseconds, verified.epochMilliseconds)
            ;(await app.post('/email/verification-notification')).assertJson({ sent: false })
            sent.assertSentTimes(VerifyEmailMail, 1)
        })
    })

    test('a guest is sent to sign in, and back to the link after', async () => {
        await withApp(async ({ app, sent, ada }) => {
            await signIn(app, 'ada@example.com')
            await app.post('/email/verification-notification')
            const link = lastLink(sent)
            const guest = new TestApplication(app.app, app.clock)
            ;(await guest.get(link)).assertRedirect('/login')
            ;(await guest.post('/login', { json: { email: 'ada@example.com', password } })).assertRedirect(link)
            ;(await guest.get(link)).assertRedirect('/home')
            assert.ok((await reload(app, ada)).emailVerifiedAt !== null)
        })
    })

    test('an altered or expired link is an invalid signature (403)', async () => {
        await withApp(async ({ app, sent, ada }) => {
            await signIn(app, 'ada@example.com')
            await app.post('/email/verification-notification')
            const link = lastLink(sent)
            const url = new URL(link, 'https://shop.test')
            const later = new URL(url)
            later.searchParams.set('expires', String(Number(url.searchParams.get('expires')) + 3600))
            const unsigned = new URL(url)
            unsigned.searchParams.delete('signature')
            for (const altered of [later, unsigned]) {
                ;(await app.get(`${altered.pathname}${altered.search}`, { headers: { accept: 'application/json' } }))
                    .assertForbidden()
                    .assertJson({ message: 'Invalid signature.' })
            }
            app.travel('61 minutes')
            ;(await app.get(link, { headers: { accept: 'application/json' } }))
                .assertForbidden()
                .assertJson({ message: 'Invalid signature.' })
            assert.equal((await reload(app, ada)).emailVerifiedAt, null)
        })
    })

    test("another user's link, or a link to an earlier address, does not verify (403)", async () => {
        await withApp(async ({ app, sent, ada, grace }) => {
            await signIn(app, 'ada@example.com')
            await app.post('/email/verification-notification')
            const adaLink = lastLink(sent)
            const other = new TestApplication(app.app, app.clock)
            await signIn(other, 'grace@example.com')
            const message = 'This verification link is not for this account or address.'
            ;(await other.get(adaLink, { headers: { accept: 'application/json' } })).assertForbidden().assertJson({ message })
            assert.equal((await reload(app, grace)).emailVerifiedAt, null)

            await app.app.scope(async () => (await User.find(ada.id))!.update({ email: 'ada@lovelace.example' }))
            ;(await app.get(adaLink, { headers: { accept: 'application/json' } })).assertForbidden().assertJson({ message })
            assert.equal((await reload(app, ada)).emailVerifiedAt, null)
            // The new address gets its own link at once, and that one works.
            ;(await app.post('/email/verification-notification')).assertJson({ sent: true })
            assert.ok(sent.sent(VerifyEmailMail).at(-1)?.hasTo('ada@lovelace.example'))
            ;(await app.get(lastLink(sent))).assertRedirect('/home')
        })
    })

    test("a correctly signed link with the user's address hash but another user's id does not verify (403)", async () => {
        await withApp(async ({ app, ada, grace }) => {
            await signIn(app, 'ada@example.com')
            const hash = createHash('sha256').update('ada@example.com').digest('hex')
            const expires = app.clock.now().add({ minutes: 60 })
            const link = await app.app.scope(async () =>
                signUrl(new URL(`/verify-email/${grace.id}/${hash}`, 'https://shop.test'), expires),
            )
            ;(await app.get(`${link.pathname}${link.search}`, { headers: { accept: 'application/json' } }))
                .assertForbidden()
                .assertJson({ message: 'This verification link is not for this account or address.' })
            assert.equal((await reload(app, ada)).emailVerifiedAt, null)
            assert.equal((await reload(app, grace)).emailVerifiedAt, null)
        })
    })

    test('one link a minute per user and address', async () => {
        await withApp(async ({ app, sent }) => {
            await signIn(app, 'ada@example.com')
            ;(await app.post('/email/verification-notification')).assertJson({ sent: true })
            ;(await app.post('/email/verification-notification')).assertJson({ sent: false })
            app.travel('61 seconds')
            ;(await app.post('/email/verification-notification')).assertJson({ sent: true })
            sent.assertSentTimes(VerifyEmailMail, 2)
        })
    })

    test('verification.url() builds the same kind of link, for an application that sends its own mail', async () => {
        await withApp(
            async ({ app, ada }) => {
                const url = await app.app.scope(async () => verification.url(ada, verifyEmail))
                assert.match(url, /^https:\/\/shop\.test\/verify-email\/\d+\/[0-9a-f]{64}\?expires=\d+&signature=/)
                await signIn(app, 'ada@example.com')
                const parsed = new URL(url)
                ;(await app.get(`${parsed.pathname}${parsed.search}`)).assertRedirect('/home')
                assert.ok((await reload(app, ada)).emailVerifiedAt !== null)
            },
            { AUTH_VERIFY_EXPIRES: '2 hours' },
        )
    })

    test('the errors are 403s with their own codes', () => {
        assert.equal(new InvalidSignatureError().status, 403)
        assert.equal(new InvalidSignatureError().code, 'E_INVALID_SIGNATURE')
        assert.equal(new InvalidVerificationLinkError().status, 403)
        assert.equal(new InvalidVerificationLinkError().code, 'E_INVALID_VERIFICATION_LINK')
    })
})
