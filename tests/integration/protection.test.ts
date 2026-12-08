// CSRF protection and rate limiting.
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
import { describe, test } from 'node:test'
import { csrf, json, rateLimit, ThrottleError, throttle, TokenMismatchError } from 'mimarjs/http'
import { session } from 'mimarjs/session'
import { createTestApp, type TestApplication } from 'mimarjs/testing'
import { setup } from '../fixtures/app/bootstrap.ts'

const application = setup
    .withRouting((routing) => {
        routing.web((route) => {
            route.get('/form', () => json({ token: session.token() }))
            route.post('/submit', () => json({ ok: true }))
            route.post('/webhooks/stripe', () => json({ ok: true }))
            route.post('/hooks/a+b', () => json({ ok: true }))
            route.post('/slow', () => json({ ok: true })).timeout('100ms')
            route.post('/login', () => {
                session.regenerate()
                return json({ token: session.token() })
            })
            route.post('/strict', () => json({ ok: true })).middleware(csrf({ originOnly: true }))
        })
        routing.api((route) => {
            route.get('/limited', () => json({})).middleware(throttle({ perMinute: 3, by: 'ip' }))
            route.get('/shared-a', () => json({})).middleware(throttle({ perMinute: 2, name: 'shared' }))
            route.get('/shared-b', () => json({})).middleware(throttle({ perMinute: 2, name: 'shared' }))
            route.get('/by-key', () => json({})).middleware(throttle({ per: [2, '1 hour'], by: (request) => request.header('x-api-key') }))
            route.post('/attempt', async () => json(await rateLimit.attempt('login:ada@example.com', { perMinute: 2 })))
        })
    })
    .withMiddleware((middleware) => {
        middleware.web.replace(csrf, csrf({ except: ['/webhooks/*', '/hooks/a+b'] }))
    })
    .create()

const app = () => createTestApp(application, { env: { LOG_CHANNEL: 'null' } })

async function browser(): Promise<{ instance: TestApplication; client: TestApplication; token: string; xsrf: string }> {
    const instance = await app()
    const client = instance.withCsrf()
    const page = await client.get('/form')
    const xsrf = page.cookies().find((cookie) => cookie.name === 'XSRF-TOKEN')!.value
    return { instance, client, token: page.json<{ token: string }>().token, xsrf }
}

describe('csrf', () => {
    // method, Sec-Fetch-Site, how the token is sent, path, expected status
    const table: [string, string | null, 'none' | 'field' | 'header' | 'xsrf' | 'wrong' | 'json', string, number][] = [
        ['GET', null, 'none', '/form', 200],
        ['HEAD', null, 'none', '/form', 200],
        ['POST', 'same-origin', 'none', '/submit', 200],
        ['POST', 'same-site', 'none', '/submit', 419],
        ['POST', 'cross-site', 'none', '/submit', 419],
        ['POST', null, 'none', '/submit', 419],
        ['POST', null, 'field', '/submit', 200],
        ['POST', null, 'json', '/submit', 200],
        ['POST', null, 'header', '/submit', 200],
        ['POST', null, 'xsrf', '/submit', 200],
        ['POST', 'cross-site', 'wrong', '/submit', 419],
        // A page on another site or origin cannot have read the token: from there it counts only in a header.
        ['POST', 'cross-site', 'field', '/submit', 419],
        ['POST', 'same-site', 'field', '/submit', 419],
        ['POST', 'cross-site', 'header', '/submit', 200],
        ['POST', 'none', 'field', '/submit', 200],
        ['POST', null, 'none', '/webhooks/stripe', 200],
        // csrf() runs after routing: it sees the path of the route that matched, however the client spelled it.
        ['POST', null, 'none', '/hooks/a%2Bb', 200],
        ['POST', null, 'none', '/submit/', 419],
        ['POST', null, 'header', '/submit/', 200],
        ['POST', null, 'header', '/strict', 419],
        ['POST', 'same-origin', 'none', '/strict', 200],
    ]
    for (const [method, site, via, path, status] of table) {
        test(`${method} ${path}, Sec-Fetch-Site ${site ?? 'absent'}, token ${via} → ${status}`, async () => {
            const { instance, client, token, xsrf } = await browser()
            const headers: Record<string, string> = { accept: 'application/json' }
            if (site !== null) headers['sec-fetch-site'] = site
            if (via === 'header') headers['x-csrf-token'] = token
            if (via === 'xsrf') headers['x-xsrf-token'] = xsrf
            // The last character changed, to one it is not (a token ending in x would otherwise stay right).
            if (via === 'wrong') headers['x-csrf-token'] = `${token.slice(0, -1)}${token.endsWith('x') ? 'y' : 'x'}`
            const options =
                via === 'field' ? { headers, form: { _token: token } } : via === 'json' ? { headers, json: { _token: token } } : { headers }
            ;(await client.request(method, path, options)).assertStatus(status)
            await instance.app.close()
        })
    }

    test('a request from another site without a token header is refused before its body is read', async () => {
        const { instance } = await browser()
        let pulled = 0
        // A multipart body that never ends: reading it would wait for ever.
        const body = new ReadableStream<Uint8Array>(
            {
                pull: async (controller) => {
                    pulled++
                    if (pulled === 1)
                        controller.enqueue(new TextEncoder().encode('--B\r\nContent-Disposition: form-data; name="_token"\r\n\r\n'))
                    else await new Promise(() => {})
                },
            },
            { highWaterMark: 0 },
        )
        const answer = instance.app.http.fetch(
            new Request('http://localhost/submit', {
                method: 'POST',
                headers: { 'content-type': 'multipart/form-data; boundary=B', 'sec-fetch-site': 'cross-site', accept: 'application/json' },
                body,
                duplex: 'half',
            } as RequestInit),
        )
        const response = await Promise.race([answer, wait(2000).then(() => null)])
        assert.ok(response !== null, 'the request was still reading its body after 2 seconds')
        assert.equal(response.status, 419)
        assert.equal(pulled, 0)
        await instance.app.close()
    })

    test('a body that arrives too slowly for the route is answered 503, not taken for a missing token', async () => {
        const { instance } = await browser()
        let sent = 0
        // a space every 20 ms, for two seconds
        const body = new ReadableStream<Uint8Array>({
            pull: async (controller) => {
                await wait(20)
                if (++sent > 100) controller.close()
                else controller.enqueue(new Uint8Array([0x20]))
            },
        })
        const started = performance.now()
        const response = await instance.app.http.fetch(
            new Request('http://localhost/slow', {
                method: 'POST',
                headers: { 'content-type': 'application/json', accept: 'application/json' },
                body,
                duplex: 'half',
            } as RequestInit),
        )
        assert.equal(response.status, 503)
        assert.ok(performance.now() - started < 1000)
        await instance.app.close()
    })

    test('a failure answers 419: "Page Expired" for browsers, the message for JSON clients', async () => {
        const { instance, client } = await browser()
        ;(await client.post('/submit', { headers: { accept: 'application/json' } }))
            .assertStatus(419)
            .assertExactJson({ message: 'CSRF token mismatch.' })
        ;(await client.post('/submit', { headers: { accept: 'text/html' } })).assertStatus(419).assertSee('419 Page Expired')
        assert.equal(new TokenMismatchError().code, 'E_TOKEN_MISMATCH')
        assert.equal(new TokenMismatchError().message, 'CSRF token mismatch.')
        await instance.app.close()
    })

    test('signing in gives the session a new token: the old one stops working', async () => {
        const { instance, client, token } = await browser()
        const fresh = (await client.post('/login', { headers: { 'x-csrf-token': token } })).assertOk().json<{ token: string }>().token
        assert.notEqual(fresh, token)
        ;(await client.post('/submit', { headers: { 'x-csrf-token': token, accept: 'application/json' } })).assertStatus(419)
        ;(await client.post('/submit', { headers: { 'x-csrf-token': fresh } })).assertOk()
        await instance.app.close()
    })

    test('the XSRF-TOKEN cookie is readable by scripts and encrypted', async () => {
        const { instance, client, token } = await browser()
        const response = await client.get('/form')
        const cookie = response.cookies().find((item) => item.name === 'XSRF-TOKEN')!
        assert.equal(cookie.attributes.httponly, undefined)
        assert.notEqual(cookie.value, token)
        response.assertCookie('XSRF-TOKEN', token)
        await instance.app.close()
    })

    test('test requests pass by default, as same-origin requests', async () => {
        const instance = await app()
        ;(await instance.post('/submit')).assertOk()
        await instance.app.close()
    })
})

describe('rate limiting', () => {
    test('a route allows its limit, then answers 429 with Retry-After until a token comes back', async () => {
        const instance = await app()
        for (const remaining of ['2', '1', '0']) {
            ;(await instance.get('/api/limited'))
                .assertOk()
                .assertHeader('x-ratelimit-limit', '3')
                .assertHeader('x-ratelimit-remaining', remaining)
        }
        const refused = await instance.get('/api/limited', { headers: { accept: 'application/json' } })
        refused.assertTooManyRequests().assertHeader('retry-after', '20').assertExactJson({ message: 'Too Many Attempts.' })
        instance.travel('20 seconds')
        ;(await instance.get('/api/limited')).assertOk().assertHeader('x-ratelimit-remaining', '0')
        await instance.app.close()
    })

    test('each IP has its own bucket; a named limit is shared between routes', async () => {
        const instance = await app()
        for (let index = 0; index < 3; index++) await instance.get('/api/limited')
        ;(await instance.get('/api/limited')).assertTooManyRequests()
        ;(await instance.withIp('10.0.0.2').get('/api/limited')).assertOk()
        ;(await instance.get('/api/shared-a')).assertOk()
        ;(await instance.get('/api/shared-b')).assertOk()
        ;(await instance.get('/api/shared-a')).assertTooManyRequests()
        await instance.app.close()
    })

    test('an IPv6 client is limited by its /64, an IPv4-mapped or NAT64 address as the IPv4 address', async () => {
        const instance = await app()
        // One /64 is one subscriber, however many of its addresses it sends from.
        for (const ip of ['2001:db8:1:2::1', '2001:0db8:0001:0002::2', '2001:DB8:1:2:ffff:ffff:ffff:ffff'])
            (await instance.withIp(ip).get('/api/limited')).assertOk()
        ;(await instance.withIp('2001:db8:1:2:abcd::9').get('/api/limited')).assertTooManyRequests()
        ;(await instance.withIp('2001:db8:1:3::1').get('/api/limited')).assertOk()
        ;(await instance.withIp('2001:db8::1').get('/api/limited')).assertOk()
        for (const ip of ['::FFFF:198.51.100.7', '::ffff:198.51.100.7', '198.51.100.7'])
            (await instance.withIp(ip).get('/api/limited')).assertOk()
        ;(await instance.withIp('198.51.100.7').get('/api/limited')).assertTooManyRequests()
        ;(await instance.withIp('198.51.100.8').get('/api/limited')).assertOk()
        // A NAT64 gateway (64:ff9b::/96) carries IPv4 clients: each counts as its IPv4 address, not as the gateway's /64.
        for (const ip of ['64:ff9b::203.0.113.1', '64:FF9B::CB00:7101', '203.0.113.1'])
            (await instance.withIp(ip).get('/api/limited')).assertOk()
        ;(await instance.withIp('64:ff9b::203.0.113.1').get('/api/limited')).assertTooManyRequests()
        ;(await instance.withIp('64:ff9b::203.0.113.2').get('/api/limited')).assertOk()
        // Outside that /96 (the local-use 64:ff9b:1::/48 included) an address is an IPv6 client like any other.
        for (const ip of ['64:ff9b:1::203.0.113.1', '64:ff9b:1::cb00:7102', '64:ff9b:1::1'])
            (await instance.withIp(ip).get('/api/limited')).assertOk()
        ;(await instance.withIp('64:ff9b:1::2').get('/api/limited')).assertTooManyRequests()
        // A key function that gives null counts by the address the same way.
        for (let index = 0; index < 2; index++) (await instance.withIp(`2001:db8:9:9::${index + 1}`).get('/api/by-key')).assertOk()
        ;(await instance.withIp('2001:db8:9:9::3').get('/api/by-key')).assertTooManyRequests()
        await instance.app.close()
    })

    test('a limit by a key of your own', async () => {
        const instance = await app()
        const alice = instance.withHeaders({ 'x-api-key': 'alice' })
        ;(await alice.get('/api/by-key')).assertOk()
        ;(await alice.get('/api/by-key')).assertOk()
        ;(await alice.get('/api/by-key')).assertTooManyRequests().assertHeader('retry-after', '1800')
        ;(await instance.withHeaders({ 'x-api-key': 'bob' }).get('/api/by-key')).assertOk()
        await instance.app.close()
    })

    test('the limit holds under concurrent requests', async () => {
        const instance = await app()
        const responses = await Promise.all(Array.from({ length: 20 }, () => instance.get('/api/limited')))
        assert.equal(responses.filter((response) => response.status === 200).length, 3)
        assert.equal(responses.filter((response) => response.status === 429).length, 17)
        await instance.app.close()
    })

    test('rateLimit.attempt() throws ThrottleError when the key is exhausted', async () => {
        const instance = await app()
        ;(await instance.post('/api/attempt')).assertOk().assertJson({ allowed: true, remaining: 1 })
        ;(await instance.post('/api/attempt')).assertOk().assertJson({ remaining: 0 })
        ;(await instance.post('/api/attempt')).assertTooManyRequests().assertHeader('retry-after', '30')
        await instance.app.scope(async () => {
            assert.equal(await rateLimit.remaining('login:ada@example.com', { perMinute: 2 }), 0)
            await rateLimit.clear('login:ada@example.com')
            assert.equal(await rateLimit.remaining('login:ada@example.com', { perMinute: 2 }), 2)
        })
        const error = new ThrottleError({ limit: 5, retryAfter: 12 })
        assert.equal(error.message, 'Too Many Attempts.')
        assert.equal(error.code, 'E_THROTTLED')
        assert.equal(error.headers['retry-after'], '12')
        await instance.app.close()
    })

    test('a limit that is not a whole number of attempts is refused when it is defined', () => {
        assert.throws(() => throttle({ perMinute: 0 }), {
            code: 'E_INVALID_LIMIT',
            message: 'A rate limit is a whole number of attempts (at least 1) over a duration, not {"perMinute":0}.',
        })
    })
})
