// http.fake(): routes, answers, sequences, failed connections, recorded requests, assertions, stray requests, and the
// retry schedule, which faked requests follow as real ones do.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { ConnectionError, HttpClientError, http, StrayRequestError } from 'mimarjs/http-client'
import { defineTests } from 'mimarjs/testing'
import { app as fixture } from '../fixtures/app/bootstrap.ts'
import { inApp } from './support.ts'

describe('routes', () => {
    test('the first pattern that matches answers; a pattern may match the end of the URL, and * matches anything', async () => {
        await inApp(async () => {
            http.fake({
                'api.github.com/users/*': http.response({ login: 'octocat' }),
                'api.github.com/*': http.response('Not found', 404),
                '*': http.response({ echoed: true }, 202, { 'x-fake': 'yes' }),
            })
            const user = await http.get('https://api.github.com/users/octocat?per_page=5')
            assert.equal(user.status, 200)
            assert.equal(user.headers.get('content-type'), 'application/json')
            assert.deepEqual(await user.json(), { login: 'octocat' })

            const missing = await http.get('https://api.github.com/repos')
            assert.equal(missing.status, 404)
            assert.equal(missing.statusText, 'Not Found')
            assert.equal(await missing.text(), 'Not found')

            const other = await http.post('https://example.com/hooks', { json: {} })
            assert.equal(other.status, 202)
            assert.equal(other.headers.get('x-fake'), 'yes')
        })
    })

    test('a request no route matches gets an empty 200 response; calling fake() again adds routes', async () => {
        await inApp(async () => {
            const first = http.fake({ 'example.com/a': http.response('a') })
            const empty = await http.get('https://example.com/elsewhere')
            assert.equal(empty.status, 200)
            assert.equal(await empty.text(), '')

            const second = http.fake({ 'example.com/b': http.response('b') })
            assert.equal(second, first)
            assert.equal(await (await http.get('https://example.com/a')).text(), 'a')
            assert.equal(await (await http.get('https://example.com/b')).text(), 'b')
            second.assertSentCount(3)
        })
    })

    test('a route function receives the request and answers', async () => {
        await inApp(async () => {
            http.fake({
                'api.example.com/*': (request) =>
                    request.hasHeader('authorization', 'Bearer secret') ? http.response({ ok: true }) : http.response({}, 401),
            })
            assert.equal((await http.withToken('secret').get('https://api.example.com/me')).status, 200)
            assert.equal((await http.withToken('wrong').get('https://api.example.com/me')).status, 401)
        })
    })

    test('http.response() takes text, bytes or JSON, and checks the status', async () => {
        await inApp(async () => {
            http.fake({
                'example.com/bytes': http.response(new Uint8Array([1, 2, 3]), 200, { 'content-type': 'application/octet-stream' }),
                'example.com/list': http.response([1, 2]),
                'example.com/empty': http.response(null, 204),
            })
            assert.deepEqual(await (await http.get('https://example.com/bytes')).bytes(), new Uint8Array([1, 2, 3]))
            assert.deepEqual(await (await http.get('https://example.com/list')).json(), [1, 2])
            assert.equal((await http.get('https://example.com/empty')).status, 204)
            assert.equal((await http.head('https://example.com/list')).status, 200)
        })
        assert.throws(() => http.response({}, 99), {
            code: 'E_HTTP_CLIENT_FAKE',
            message: 'http.response() takes a status from 100 to 599, not 99.',
        })
    })

    test('a sequence answers in turn, then fails the test, or keeps giving whenEmpty', async () => {
        await inApp(async () => {
            http.fake({
                'example.com/once': http.sequence([http.response('first'), http.response('second')]),
                'example.com/forever': http.sequence([http.response('first')], { whenEmpty: http.response('later', 404) }),
            })
            assert.equal(await (await http.get('https://example.com/once')).text(), 'first')
            assert.equal(await (await http.get('https://example.com/once')).text(), 'second')
            await assert.rejects(http.get('https://example.com/once'), {
                code: 'E_HTTP_CLIENT_SEQUENCE_EMPTY',
                message:
                    'GET https://example.com/once was answered by an http.sequence() that has no answers left. Add answers, or give the sequence a whenEmpty answer.',
            })
            assert.equal(await (await http.get('https://example.com/forever')).text(), 'first')
            const later = await http.get('https://example.com/forever')
            assert.equal(later.status, 404)
            assert.equal(await later.text(), 'later')
        })
    })

    test('http.failedConnection() rejects as an unreachable host does', async () => {
        await inApp(async () => {
            http.fake({ 'api.github.com/*': http.failedConnection(), 'example.com/*': http.failedConnection('the TLS handshake failed') })
            await assert.rejects(http.get('https://api.github.com/user?token=t'), (error: unknown) => {
                assert.ok(error instanceof ConnectionError)
                assert.equal(error.message, 'The GET request to https://api.github.com/user could not connect: the connection was refused.')
                return true
            })
            await assert.rejects(http.get('https://example.com/'), {
                message: 'The GET request to https://example.com/ could not connect: the TLS handshake failed.',
            })
        })
    })
})

describe('recorded requests and assertions', () => {
    test('requests carry their method, URL, headers and body; data() reads JSON, forms and multipart fields', async () => {
        await inApp(async () => {
            const outgoing = http.fake()
            await http.post('https://example.com/users?team=1', { json: { name: 'Ada' }, headers: { 'x-tenant': 'acme' } })
            await http.put('https://example.com/form', { form: { name: 'Grace', tag: ['a', 'b'] } })
            await http.post('https://example.com/upload', {
                multipart: { title: 'Q3', report: new File(['x'], 'q3.pdf', { type: 'application/pdf' }) },
            })

            const [first, second, third] = outgoing.sent()
            assert.equal(first!.method, 'POST')
            assert.equal(first!.url, 'https://example.com/users?team=1')
            assert.equal(first!.hasHeader('x-tenant', 'acme'), true)
            assert.equal(first!.hasHeader('content-type', 'application/json'), true)
            assert.equal(first!.text(), '{"name":"Ada"}')
            assert.deepEqual(first!.json(), { name: 'Ada' })
            assert.deepEqual(first!.data(), { name: 'Ada' })
            assert.deepEqual(second!.data(), { name: 'Grace', tag: ['a', 'b'] })
            assert.deepEqual(third!.data(), { title: 'Q3' })
            assert.equal(third!.hasFile('report', 'q3.pdf'), true)
            assert.equal(third!.hasFile('report', 'other.pdf'), false)
            assert.match(third!.headers.get('content-type')!, /^multipart\/form-data; boundary=/)
            assert.match(third!.text(), /filename="q3.pdf"/)

            outgoing.assertSent((request) => request.method === 'PUT' && request.data().name === 'Grace')
            outgoing.assertNotSent((request) => request.url.includes('/posts'))
            outgoing.assertSentCount(3)
            assert.equal(outgoing.sent((request) => request.method === 'POST').length, 2)
        })
    })

    test('failed assertions say what was sent', async () => {
        await inApp(async () => {
            const outgoing = http.fake()
            assert.throws(() => outgoing.assertSent(() => true), {
                message: 'Expected a matching request to be sent, but none was. Nothing was sent.',
            })
            outgoing.assertNothingSent()
            await http.get('https://example.com/a')
            assert.throws(() => outgoing.assertNothingSent(), {
                message: 'Expected no requests to be sent. Sent: GET https://example.com/a.',
            })
            assert.throws(() => outgoing.assertSentCount(2), {
                message: 'Expected 2 requests to be sent, but 1 were. Sent: GET https://example.com/a.',
            })
            assert.throws(() => outgoing.assertNotSent((request) => request.method === 'GET'), {
                message: 'Expected no matching request, but GET https://example.com/a was sent.',
            })
            assert.throws(() => outgoing.assertSent((request) => request.method === 'POST'), {
                message: 'Expected a matching request to be sent, but none was. Sent: GET https://example.com/a.',
            })
        })
    })
})

describe('stray requests', () => {
    test('after preventStrayRequests(), a request no route matches fails and names itself', async () => {
        await inApp(async () => {
            http.fake({ 'api.github.com/*': http.response({}) }).preventStrayRequests()
            await http.get('https://api.github.com/user')
            await assert.rejects(http.post('https://api.stripe.com/v1/charges?key=sk', { form: { amount: 100 } }), (error: unknown) => {
                assert.ok(error instanceof StrayRequestError)
                assert.equal(
                    error.message,
                    "The test sent POST https://api.stripe.com/v1/charges, which no http.fake() route matches, and stray requests are prevented. Add a route for it: http.fake({ 'api.stripe.com/v1/charges': http.response(…) }).",
                )
                return true
            })
        })
    })

    test('defineTests({ preventStrayRequests: true }) prevents them in every test', async () => {
        let pending: Promise<void> | undefined
        const test = defineTests(fixture, {
            env: { LOG_CHANNEL: 'null' },
            preventStrayRequests: true,
            runner: (_name, fn) => {
                pending = fn()
            },
        })
        test('a test', async () => {
            await assert.rejects(http.get('https://example.com/'), { code: 'E_HTTP_CLIENT_STRAY_REQUEST' })
            http.fake({ 'example.com/*': http.response('ok') })
            assert.equal(await (await http.get('https://example.com/')).text(), 'ok')
        })
        await pending
    })
})

describe('retries', () => {
    test('a failed request is retried with the backoff, which moves a frozen clock instead of waiting', async () => {
        await inApp(async (app) => {
            const start = app.freezeTime()
            const outgoing = http.fake({
                'api.stripe.com/*': http.sequence([http.response({}, 500), http.response({}, 503), http.response({ id: 'ch_1' })]),
            })
            const response = await http.retry(3, ['100ms', '200ms']).post('https://api.stripe.com/v1/charges', { json: { amount: 1 } })
            assert.deepEqual(await response.json(), { id: 'ch_1' })
            outgoing.assertSentCount(3)
            assert.equal(app.clock.now().since(start).total('millisecond'), 300)
        })
    })

    test('the last backoff repeats, and a connection failure is retried', async () => {
        await inApp(async (app) => {
            const start = app.freezeTime()
            http.fake({
                'example.com/*': http.sequence([
                    http.failedConnection(),
                    http.failedConnection(),
                    http.failedConnection(),
                    http.response('ok'),
                ]),
            })
            const response = await http.retry(4, '1s').get('https://example.com/')
            assert.equal(await response.text(), 'ok')
            assert.equal(app.clock.now().since(start).total('second'), 3)
        })
    })

    test('after the last attempt, a failed status resolves, or rejects with throw(); a connection failure rejects', async () => {
        await inApp(async () => {
            http.fake({ 'example.com/status': http.response({ error: 'busy' }, 500), 'example.com/down': http.failedConnection() })
            const outgoing = http.fake()
            const response = await http.retry(2).get('https://example.com/status')
            assert.equal(response.status, 500)
            await assert.rejects(http.retry(2).throw().get('https://example.com/status'), (error: unknown) => {
                assert.ok(error instanceof HttpClientError)
                assert.equal(
                    error.message,
                    'The GET request to https://example.com/status returned 500 Internal Server Error: {"error":"busy"}',
                )
                return true
            })
            await assert.rejects(http.retry(2).get('https://example.com/down'), { name: 'ConnectionError' })
            outgoing.assertSentCount(6)
        })
    })

    test('when decides which failures are retried', async () => {
        await inApp(async () => {
            const outgoing = http.fake({
                'example.com/limited': http.sequence([http.response({}, 429), http.response({}, 404), http.response('never')]),
            })
            const seen: string[] = []
            const response = await http
                .retry(3, [], {
                    when: (error, response) => {
                        seen.push(`${error.name} ${response?.status ?? 'none'}`)
                        return response?.status === 429 || !response
                    },
                })
                .get('https://example.com/limited')
            assert.equal(response.status, 404)
            assert.deepEqual(seen, ['HttpClientError 429', 'HttpClientError 404'])
            outgoing.assertSentCount(2)
        })
    })

    test('a request that is refused, not failed, is not retried', async () => {
        await inApp(async () => {
            const outgoing = http.fake({ 'example.com/*': http.response('ok') }).preventStrayRequests()
            await assert.rejects(http.retry(3).get('https://elsewhere.test/'), { name: 'StrayRequestError' })
            outgoing.assertSentCount(1)
        })
    })

    test("a 429 or 503 response's Retry-After lengthens the wait, or ends the retries when it is longer than the timeout", async () => {
        await inApp(async (app) => {
            const start = app.freezeTime(Temporal.Instant.from('2026-01-05T10:00:00Z'))
            http.fake({
                'example.com/seconds': http.sequence([http.response({}, 429, { 'retry-after': '2' }), http.response('ok')]),
                'example.com/date': http.sequence([
                    http.response({}, 503, { 'retry-after': 'Mon, 05 Jan 2026 10:00:07 GMT' }),
                    http.response('ok'),
                ]),
                'example.com/long': http.sequence([http.response({}, 429, { 'retry-after': '3600' }), http.response('never')]),
            })
            await http.retry(2, '100ms').get('https://example.com/seconds')
            assert.equal(app.clock.now().since(start).total('millisecond'), 2000)
            await http.retry(2, '100ms').get('https://example.com/date')
            assert.equal(app.clock.now().since(start).total('millisecond'), 7000)
            const long = await http.retry(2, '100ms').get('https://example.com/long')
            assert.equal(long.status, 429)
            assert.equal(app.clock.now().since(start).total('millisecond'), 7000)
        })
    })

    test('without a frozen clock, faked retries do not wait', async () => {
        await inApp(async () => {
            http.fake({ 'example.com/*': http.sequence([http.response({}, 500), http.response('ok')]) })
            const started = performance.now()
            await http.retry(2, '10s').get('https://example.com/')
            assert.ok(performance.now() - started < 1000)
        })
    })
})
