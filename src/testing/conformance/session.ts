// The session driver conformance suite: every driver, built-in or custom, passes the same tests.
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, test as nodeTest } from 'node:test'
import type { SessionConfig } from '../../config/index.ts'
import { Encrypter, generateKey, parseKey } from '../../crypt/index.ts'
import { HttpResponse } from '../../http/index.ts'
import type { JsonValue } from '../../support/index.ts'
import { type Session, SessionManager, type SessionStoreFactory } from '../../session/index.ts'
import { duration, TestClock } from '../../time/index.ts'

export interface SessionConformanceOptions {
    /**
     * Whether concurrent requests on one session keep each other's writes. True for drivers that store sessions on the
     * server; the cookie driver cannot (the browser keeps whichever cookie arrives last).
     */
    concurrent?: boolean
    /**
     * Runs each test inside a unit of work of an application, for a driver whose store needs one (the database driver:
     * `{ scope: (work) => app.scope(work) }`).
     */
    scope?: (work: () => Promise<void>) => Promise<void>
    /** Changes the configuration the suite's session manager is made with: the table of the database driver. */
    config?: Partial<SessionConfig>
}

/**
 * Runs the session conformance suite for a driver: `testSessionDriver('redis', (context) => new RedisSessionStore(…))`.
 * Pass 'cookie' to test the cookie driver.
 */
export function testSessionDriver(name: string, driver: SessionStoreFactory | 'cookie', options: SessionConformanceOptions = {}): void {
    const concurrent = options.concurrent ?? driver !== 'cookie'
    const around = options.scope ?? ((work: () => Promise<void>) => work())
    type Body = () => Promise<void>
    /** node:test's `test`, with each body run through `options.scope`. */
    const test = (title: string, ...args: [body: Body] | [settings: { skip: string | false }, body: Body]) => {
        const [settings, body] = args.length === 1 ? [{}, args[0]] : args
        return nodeTest(title, settings, () => around(body))
    }

    describe(`session driver: ${name}`, () => {
        let basePath = ''
        before(async () => {
            basePath = await mkdtemp(join(tmpdir(), 'mimar-session-'))
        })
        after(async () => {
            await rm(basePath, { recursive: true, force: true })
        })

        const build = () => {
            const clock = new TestClock()
            const config: SessionConfig = {
                driver: driver === 'cookie' ? 'cookie' : name,
                lifetime: duration('120 minutes'),
                expireOnClose: false,
                cookie: 'conformance-session',
                domain: null,
                path: '/',
                secure: false,
                sameSite: 'lax',
                files: 'sessions',
                connection: null,
                table: 'sessions',
                ...options.config,
            }
            const encrypter = new Encrypter(parseKey(generateKey()))
            const manager = new SessionManager({
                config,
                basePath,
                clock,
                encrypter,
                drivers: driver === 'cookie' ? new Map() : new Map([[name, driver]]),
            })
            /** One request: opens the session the cookie names, runs `work`, saves, and returns the new cookie. */
            const request = async (cookie: string | null, work: (session: Session) => void | Promise<void> = () => {}) => {
                const session = await manager.open(cookie)
                await work(session)
                const response = await manager.save(session, new HttpResponse(204, { kind: 'empty' }))
                return response.cookies.find((item) => item.name === 'conformance-session')!.value
            }
            const read = async (cookie: string | null) => (await manager.open(cookie)).all()
            /** A manager with the same key and store, whose cookie has another name. */
            const renamed = () =>
                new SessionManager({
                    config: { ...config, cookie: 'other-session' },
                    basePath,
                    clock,
                    encrypter,
                    drivers: driver === 'cookie' ? new Map() : new Map([[name, () => manager.store()!]]),
                })
            return { manager, clock, request, read, renamed, sessionEncrypter: encrypter.forPurpose('session') }
        }

        test('a value put in one request is there in the next', async () => {
            const { request, read } = build()
            const cookie = await request(null, (session) => session.put({ cart: [1, 2], user: { name: 'Ada' } }))
            const data = await read(cookie)
            assert.deepEqual(data.cart, [1, 2])
            assert.deepEqual(data.user, { name: 'Ada' })
        })

        test('forget and flush are saved', async () => {
            const { request, read } = build()
            let cookie = await request(null, (session) => session.put({ a: 1, b: 2, c: 3 }))
            cookie = await request(cookie, (session) => session.forget('a'))
            assert.deepEqual([(await read(cookie)).a, (await read(cookie)).b], [undefined, 2])
            cookie = await request(cookie, (session) => session.flush())
            const data = await read(cookie)
            assert.equal(data.b, undefined)
            assert.equal(data.c, undefined)
        })

        test('a missing, altered or unknown cookie starts a new session', async () => {
            const { request, manager } = build()
            const cookie = await request(null, (session) => session.put('secret', 'x'))
            const first = await manager.open(cookie)
            assert.equal((await manager.open(null)).has('secret'), false)
            const altered = `${cookie.slice(0, -4)}${cookie.slice(-4) === 'AAAA' ? 'BBBB' : 'AAAA'}`
            const tampered = await manager.open(altered)
            assert.equal(tampered.has('secret'), false)
            assert.notEqual(tampered.id(), first.id())
            assert.equal((await manager.open('not a session')).has('secret'), false)
        })

        test('a cookie opens a session only under the name it was made for', async () => {
            const { request, read, renamed, sessionEncrypter } = build()
            const cookie = await request(null, (session) => session.put('secret', 'x'))
            assert.equal((await read(cookie)).secret, 'x')
            assert.equal((await renamed().open(cookie)).has('secret'), false)
            // A cookie of an earlier release, which did not name its cookie, starts a new session.
            const { n: _name, ...unnamed } = sessionEncrypter.decrypt<Record<string, JsonValue>>(cookie)
            assert.equal((await read(sessionEncrypter.encrypt(unnamed))).secret, undefined)
        })

        test('a session that keeps its id keeps its cookie', {
            skip: driver === 'cookie' && 'the cookie holds the session itself',
        }, async () => {
            const { request } = build()
            const cookie = await request(null, (session) => session.put('a', 1))
            assert.equal(await request(cookie), cookie)
            assert.equal(await request(cookie, (session) => session.put('b', 2)), cookie)
            assert.notEqual(await request(cookie, (session) => session.regenerate()), cookie)
        })

        test('flashed values last for exactly one more request', async () => {
            const { request, read } = build()
            let cookie = await request(null, (session) => session.flash('status', 'Saved.'))
            assert.equal((await read(cookie)).status, 'Saved.')
            cookie = await request(cookie, (session) => assert.equal(session.get('status'), 'Saved.'))
            assert.equal((await read(cookie)).status, undefined)
        })

        test('keep() holds flashed values one more request', async () => {
            const { request, read } = build()
            let cookie = await request(null, (session) => session.flash('status', 'Saved.'))
            cookie = await request(cookie, (session) => session.keep('status'))
            cookie = await request(cookie, (session) => assert.equal(session.get('status'), 'Saved.'))
            assert.equal((await read(cookie)).status, undefined)
        })

        test('regenerate() changes the id and the token and keeps the values', async () => {
            const { request, manager } = build()
            const before = await request(null, (session) => session.put('cart', [1]))
            const old = await manager.open(before)
            const after = await request(before, (session) => session.regenerate())
            const fresh = await manager.open(after)
            assert.notEqual(fresh.id(), old.id())
            assert.notEqual(fresh.token(), old.token())
            assert.deepEqual(fresh.get('cart'), [1])
            if (driver !== 'cookie') assert.equal((await manager.open(before)).has('cart'), false, 'the old id no longer opens the session')
        })

        test('invalidate() empties the session and changes its id', async () => {
            const { request, manager } = build()
            const before = await request(null, (session) => session.put('user', 7))
            const after = await request(before, (session) => session.invalidate())
            const fresh = await manager.open(after)
            assert.equal(fresh.has('user'), false)
            assert.notEqual(fresh.id(), (await manager.open(before)).id())
        })

        test('a session expires after its lifetime without requests', async () => {
            const { request, read, clock } = build()
            let cookie = await request(null, (session) => session.put('a', 1))
            clock.travel('119 minutes')
            cookie = await request(cookie)
            clock.travel('119 minutes')
            assert.equal((await read(cookie)).a, 1, 'each request extends the lifetime')
            clock.travel('2 minutes')
            assert.equal((await read(cookie)).a, undefined)
        })

        test('every session has a CSRF token that stays the same between requests', async () => {
            const { request, manager } = build()
            const cookie = await request(null)
            const token = (await manager.open(cookie)).token()
            assert.match(token, /^[A-Za-z0-9_-]{40}$/)
            assert.equal((await manager.open(await request(cookie))).token(), token)
        })

        test("concurrent requests on one session keep each other's writes", {
            skip: !concurrent && 'the driver cannot merge concurrent writes',
        }, async () => {
            const { request, manager, read } = build()
            const cookie = await request(null, (session) => session.put('shared', 0))
            const sessions = await Promise.all(Array.from({ length: 10 }, () => manager.open(cookie)))
            await Promise.all(
                sessions.map(async (session, index) => {
                    session.put(`key${index}`, index)
                    if (index === 0) session.forget('shared')
                    await manager.save(session, new HttpResponse(204, { kind: 'empty' }))
                }),
            )
            const data = await read(cookie)
            for (let index = 0; index < 10; index++) assert.equal(data[`key${index}`], index)
            assert.equal(data.shared, undefined)
        })
    })
}
