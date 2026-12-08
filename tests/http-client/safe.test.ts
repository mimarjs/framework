// http.safe(): the address policy, hosts written as addresses, DNS answers that change (rebinding), redirects, and the
// response size limit. Local servers stand in for public ones through a resolver and a policy that allow 127.0.0.1.
import assert from 'node:assert/strict'
import type { LookupAddress } from 'node:dns'
import { describe, test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { gzipSync } from 'node:zlib'
import { BlockedRequestError, HttpClientManager, http, ResponseTooLargeError } from 'mimarjs/http-client'
import { useSafeTransport } from '../../src/http-client/manager.ts'
import { type AddressPolicy, checkUrlWithoutResolving, publicAddressesOnly, safeTransport } from '../../src/http-client/safe.ts'
import type { Transport } from '../../src/http-client/transport.ts'
import { inApp, withServer } from './support.ts'

const policy = publicAddressesOnly()

/** The real policy, except that 127.0.0.1, where the test servers listen, counts as public. */
const testPolicy: AddressPolicy = { refuse: (address) => (address === '127.0.0.1' ? null : policy.refuse(address)) }

/** A resolver from a table of answers; a list of lists gives one answer per lookup, in turn. */
function resolver(answers: Record<string, string[] | string[][]>) {
    const calls: string[] = []
    const seen = new Map<string, number>()
    const resolve = async (hostname: string): Promise<LookupAddress[]> => {
        calls.push(hostname)
        const entry = answers[hostname]
        if (entry === undefined) throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${hostname}`), { code: 'ENOTFOUND' })
        const turn = seen.get(hostname) ?? 0
        seen.set(hostname, turn + 1)
        const list = Array.isArray(entry[0]) ? (entry as string[][])[Math.min(turn, entry.length - 1)]! : (entry as string[])
        return list.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }))
    }
    return { resolve, calls }
}

async function send(transport: Transport, url: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}) {
    const response = await transport({
        method: init.method ?? 'GET',
        url: new URL(url),
        headers: new Headers(init.headers),
        body: init.body ?? null,
        signal: new AbortController().signal,
    })
    return { ...response, text: response.body === null ? '' : await new Response(response.body).text() }
}

describe('the address policy', () => {
    const refused = [
        '0.0.0.0',
        '0.1.2.3',
        '10.0.0.1',
        '10.255.255.255',
        '100.64.0.1',
        '127.0.0.1',
        '127.255.255.254',
        '169.254.169.254',
        '169.254.0.1',
        '172.16.0.1',
        '172.31.255.255',
        '192.0.0.192',
        '192.0.2.1',
        '192.168.1.1',
        '198.18.0.1',
        '198.51.100.7',
        '203.0.113.9',
        '224.0.0.1',
        '239.255.255.250',
        '240.0.0.1',
        '255.255.255.255',
        '::',
        '::1',
        '::127.0.0.1',
        '::ffff:127.0.0.1',
        '::ffff:7f00:1',
        '::ffff:169.254.169.254',
        '0:0:0:0:0:ffff:a00:1',
        '64:ff9b::a9fe:a9fe',
        '64:ff9b::10.0.0.1',
        '64:ff9b:1::1',
        '2002:7f00:1::',
        '2002:a9fe:a9fe::1',
        '2001::1',
        '2001:db8::1',
        'fc00::1',
        'fd00:ec2::254',
        'fe80::1',
        'FE80::ABCD',
        'fec0::1',
        'ff02::1',
        // IPv4-translated (SIIT), documentation and segment routing ranges.
        '::ffff:0:7f00:1',
        '::ffff:0:127.0.0.1',
        '::ffff:0:808:808',
        '3fff::1',
        '3fff:fff:ffff::1',
        '5f00::1',
        // The Azure platform address, in public space, alone and inside IPv6.
        '168.63.129.16',
        '::ffff:168.63.129.16',
        '64:ff9b::a83f:8110',
        // A zone, which a resolver may add to an address, does not hide what the address is.
        'fe80::1%lo0',
        '::1%lo0',
        '::ffff:10.0.0.1%eth0',
        '::ffff:127.0.0.2%lo0',
        '::ffff:a9fe:a9fe%en0',
        '64:ff9b::10.0.0.1%eth0',
        '2002:7f00:1::%eth0',
    ]
    for (const address of refused) {
        test(`refuses ${address}`, () => {
            assert.notEqual(policy.refuse(address), null)
        })
    }

    const allowed = [
        '8.8.8.8',
        '1.1.1.1',
        '93.184.215.14',
        '172.32.0.1',
        '100.128.0.1',
        '2606:4700:4700::1111',
        '::ffff:8.8.8.8',
        '64:ff9b::808:808',
        '2002:808:808::1',
        '168.63.129.17',
        '3fff:1000::1',
        '2606:4700:4700::1111%eth0',
    ]
    for (const address of allowed) {
        test(`allows ${address}`, () => {
            assert.equal(policy.refuse(address), null)
        })
    }

    test('names the kind of address it refuses', () => {
        assert.equal(policy.refuse('169.254.169.254'), 'a link-local address, where cloud metadata services listen')
        assert.equal(policy.refuse('::ffff:10.1.2.3'), 'a private address')
        assert.equal(policy.refuse('fd00:ec2::254'), 'a unique local (private) address, where cloud metadata services listen')
        assert.equal(policy.refuse('localhost'), 'not an IP address')
        assert.equal(policy.refuse('::ffff:10.0.0.1%eth0'), 'a private address')
        assert.equal(policy.refuse('::ffff:0:7f00:1'), 'an IPv4-translated address')
        assert.equal(policy.refuse('168.63.129.16'), 'an Azure platform address, which serves virtual machines their configuration')
    })
})

describe('URLs checked without resolving', () => {
    const hostile = [
        'http://127.0.0.1/',
        'http://2130706433/',
        'http://0x7f.1/',
        'http://0177.0.0.1/',
        'http://127.1/',
        'http://[::1]/',
        'http://[::ffff:127.0.0.1]/',
        'http://[0:0:0:0:0:ffff:7f00:1]/',
        'http://169.254.169.254/latest/meta-data/',
        'http://[fd00:ec2::254]/',
        'http://localhost/',
        'http://LOCALHOST./',
        'http://admin.localhost:8080/',
        'file:///etc/passwd',
        'ftp://example.com/',
        'gopher://127.0.0.1:6379/',
    ]
    for (const url of hostile) {
        test(`refuses ${url}`, () => {
            assert.throws(() => checkUrlWithoutResolving(new URL(url), policy), BlockedRequestError)
        })
    }

    test('lets a public host name through, to be resolved', () => {
        checkUrlWithoutResolving(new URL('https://hooks.example.com/x'), policy)
        checkUrlWithoutResolving(new URL('http://[2606:4700:4700::1111]/'), policy)
    })

    test('the messages say what was refused and why', () => {
        assert.throws(() => checkUrlWithoutResolving(new URL('http://169.254.169.254/latest/meta-data/?x=1'), policy), {
            code: 'E_HTTP_CLIENT_BLOCKED',
            message:
                'The request to http://169.254.169.254/latest/meta-data/ was refused: 169.254.169.254 is a link-local address, where cloud metadata services listen.',
        })
        assert.throws(() => checkUrlWithoutResolving(new URL('file:///etc/passwd'), policy), {
            message: 'The request to file:///etc/passwd was refused: only http and https URLs can be requested, not file.',
        })
        assert.throws(() => checkUrlWithoutResolving(new URL('http://localhost:3000/'), policy), {
            message: 'The request to http://localhost:3000/ was refused: localhost is a loopback host.',
        })
    })
})

describe('http.safe() in an application', () => {
    test('refuses a private address the URL names, before connecting, while the ordinary client reaches it', async () => {
        await withServer(
            (_request, response) => void response.end('internal'),
            async (origin, received) => {
                const port = new URL(origin).port
                await inApp(async () => {
                    for (const url of [`${origin}/`, `http://localhost:${port}/`, `http://[::1]:${port}/`, `http://2130706433:${port}/`]) {
                        await assert.rejects(http.safe().get(url), { name: 'BlockedRequestError', code: 'E_HTTP_CLIENT_BLOCKED' })
                    }
                    assert.equal(received.length, 0)
                    assert.equal(await (await http.get(origin)).text(), 'internal')
                })
            },
        )
    })

    test('under the fake, an address a safe client would refuse is still refused, and is not recorded', async () => {
        await inApp(async () => {
            const outgoing = http.fake({ '*': http.response('ok') })
            await assert.rejects(http.safe().post('http://169.254.169.254/latest/api/token'), { name: 'BlockedRequestError' })
            assert.equal(await (await http.safe().post('https://hooks.example.com/x', { json: {} })).text(), 'ok')
            outgoing.assertSentCount(1)
        })
    })

    test('a response larger than the limit is refused, by its length or as it is read, after decoding', async () => {
        const big = 'x'.repeat(5000)
        await withServer(
            (request, response) => {
                const path = new URL(request.url ?? '/', 'http://localhost').pathname
                if (path === '/length') response.end(big)
                else if (path === '/chunked') {
                    response.write(big.slice(0, 2500))
                    response.end(big.slice(2500))
                } else if (path === '/bomb') {
                    response.writeHead(200, { 'content-encoding': 'gzip' })
                    response.end(gzipSync(Buffer.alloc(1_000_000)))
                } else response.end('small')
            },
            async (origin) => {
                const port = new URL(origin).port
                const { resolve } = resolver({ 'public.test': ['127.0.0.1'] })
                await inApp(async (app) => {
                    app.app.resolve(HttpClientManager)[useSafeTransport](safeTransport({ policy: testPolicy, resolve }))
                    const client = http.safe({ maxResponseSize: '1kb' })
                    assert.equal(await (await client.get(`http://public.test:${port}/small`)).text(), 'small')
                    await assert.rejects(client.get(`http://public.test:${port}/length?k=v`), (error: unknown) => {
                        assert.ok(error instanceof ResponseTooLargeError)
                        assert.equal(
                            error.message,
                            `The response from http://public.test:${port}/length is larger than the limit of 1024 bytes.`,
                        )
                        return true
                    })
                    const chunked = await client.get(`http://public.test:${port}/chunked`)
                    await assert.rejects(chunked.text(), { name: 'ResponseTooLargeError' })
                    const bomb = await client.get(`http://public.test:${port}/bomb`)
                    await assert.rejects(bomb.bytes(), { name: 'ResponseTooLargeError' })
                    const streamed = (await client.get(`http://public.test:${port}/chunked`)).stream().getReader()
                    await assert.rejects(
                        (async () => {
                            for (;;) if ((await streamed.read()).done) break
                        })(),
                        { name: 'ResponseTooLargeError' },
                    )
                    assert.equal(
                        (await (await http.safe().get(`http://public.test:${port}/length`)).text()).length,
                        5000,
                        'the default limit is 10mb',
                    )
                })
            },
        )
    })
})

describe('the safe transport', () => {
    test('resolves the host once and connects to the address it checked, so a changed DNS answer cannot redirect it', async () => {
        await withServer(
            (_request, response) => void response.end('public'),
            async (origin) => {
                const port = new URL(origin).port
                // The first answer passes the check; a second lookup (by a client that resolves again to connect) would get 10.0.0.1.
                const { resolve, calls } = resolver({ 'rebind.test': [['127.0.0.1'], ['10.0.0.1']] })
                const transport = safeTransport({ policy: testPolicy, resolve })
                const response = await send(transport, `http://rebind.test:${port}/`)
                assert.equal(response.text, 'public')
                assert.deepEqual(calls, ['rebind.test'])
                // The next connection resolves again, gets the private address, and is refused.
                await assert.rejects(send(transport, `http://rebind.test:${port}/`), {
                    name: 'BlockedRequestError',
                    message: `The request to http://rebind.test:${port}/ was refused: rebind.test resolves to 10.0.0.1, a private address.`,
                })
            },
        )
    })

    test('refuses a host when any of its addresses is refused, without connecting', async () => {
        await withServer(
            (_request, response) => void response.end('public'),
            async (origin, received) => {
                const port = new URL(origin).port
                const { resolve } = resolver({ 'mixed.test': ['127.0.0.1', '169.254.169.254'], 'metadata.test': ['fd00:ec2::254'] })
                const transport = safeTransport({ policy: testPolicy, resolve })
                await assert.rejects(send(transport, `http://mixed.test:${port}/`), {
                    message: `The request to http://mixed.test:${port}/ was refused: mixed.test resolves to 169.254.169.254, a link-local address, where cloud metadata services listen.`,
                })
                await assert.rejects(send(transport, `http://metadata.test:${port}/`), { name: 'BlockedRequestError' })
                await assert.rejects(send(transport, `http://unknown.test:${port}/`), /ENOTFOUND unknown\.test/)
                assert.equal(received.length, 0)
            },
        )
    })

    test('checks every redirect: to a host that resolves privately, to an address, to another scheme', async () => {
        await withServer(
            (request, response) => {
                const target: Record<string, string> = {
                    '/to-private-host': 'http://internal.test/admin',
                    '/to-metadata': 'http://169.254.169.254/latest/meta-data/',
                    '/to-mapped': 'http://[::ffff:a9fe:a9fe]/',
                    '/to-file': 'file:///etc/passwd',
                }
                response.writeHead(302, { location: target[request.url ?? ''] ?? '/' })
                response.end()
            },
            async (origin, received) => {
                const port = new URL(origin).port
                const { resolve } = resolver({ 'public.test': ['127.0.0.1'], 'internal.test': ['10.0.0.8'] })
                const transport = safeTransport({ policy: testPolicy, resolve })
                await assert.rejects(send(transport, `http://public.test:${port}/to-private-host`), {
                    message:
                        'The request to http://internal.test/admin was refused: internal.test resolves to 10.0.0.8, a private address.',
                })
                await assert.rejects(send(transport, `http://public.test:${port}/to-metadata`), {
                    message:
                        'The request to http://169.254.169.254/latest/meta-data/ was refused: 169.254.169.254 is a link-local address, where cloud metadata services listen.',
                })
                await assert.rejects(send(transport, `http://public.test:${port}/to-mapped`), { name: 'BlockedRequestError' })
                await assert.rejects(send(transport, `http://public.test:${port}/to-file`), {
                    message: /only http and https URLs can be requested, not file/,
                })
                assert.equal(received.length, 4)
            },
        )
    })

    test('follows allowed redirects: 303 turns a POST into a GET, credentials stay with their origin', async () => {
        await withServer(
            (request, response, body) => {
                response.end(
                    JSON.stringify({
                        method: request.method,
                        url: request.url,
                        authorization: request.headers.authorization ?? null,
                        body: body.toString(),
                    }),
                )
            },
            async (other) => {
                await withServer(
                    (request, response) => {
                        if (request.url === '/see-other') response.writeHead(303, { location: '/result' })
                        else if (request.url === '/same-origin') response.writeHead(307, { location: '/kept' })
                        else if (request.url === '/kept') {
                            response.end(JSON.stringify({ method: request.method, authorization: request.headers.authorization ?? null }))
                            return
                        } else if (request.url === '/elsewhere')
                            response.writeHead(308, { location: `${other.replace('127.0.0.1', 'other.test')}/moved` })
                        else response.writeHead(200)
                        response.end('done')
                    },
                    async (origin) => {
                        const port = new URL(origin).port
                        const { resolve } = resolver({ 'public.test': ['127.0.0.1'], 'other.test': ['127.0.0.1'] })
                        const transport = safeTransport({ policy: testPolicy, resolve })
                        const headers = { authorization: 'Bearer secret' }

                        const seeOther = await send(transport, `http://public.test:${port}/see-other`, {
                            method: 'POST',
                            body: 'payload',
                            headers,
                        })
                        assert.equal(seeOther.url, `http://public.test:${port}/result`)
                        assert.equal(seeOther.text, 'done')

                        assert.deepEqual(
                            JSON.parse(
                                (await send(transport, `http://public.test:${port}/same-origin`, { method: 'PUT', body: 'x', headers }))
                                    .text,
                            ),
                            {
                                method: 'PUT',
                                authorization: 'Bearer secret',
                            },
                        )

                        const moved = JSON.parse(
                            (await send(transport, `http://public.test:${port}/elsewhere`, { method: 'POST', body: 'again', headers }))
                                .text,
                        )
                        assert.deepEqual(moved, { method: 'POST', url: '/moved', authorization: null, body: 'again' })
                    },
                )
            },
        )
    })

    test('checks the address the socket reached, as well as the addresses the lookup returned', async () => {
        await withServer(
            (_request, response) => void response.end('public'),
            async (origin, received) => {
                const port = new URL(origin).port
                const { resolve } = resolver({ 'public.test': ['127.0.0.1'] })
                // Allows the address when the lookup asks and refuses it once connected, as if the socket had reached
                // another address than the one checked.
                const asked: string[] = []
                const changing: AddressPolicy = {
                    refuse: (address) => {
                        asked.push(address)
                        return asked.length === 1 ? null : 'a loopback address'
                    },
                }
                await assert.rejects(send(safeTransport({ policy: changing, resolve }), `http://public.test:${port}/`), {
                    name: 'BlockedRequestError',
                    message: `The request to http://public.test:${port}/ was refused: it connected to 127.0.0.1, a loopback address.`,
                })
                assert.deepEqual(asked, ['127.0.0.1', '127.0.0.1'])
                assert.equal(received.length, 0)
            },
        )
    })

    test('closes a redirect at once without reading its body, so a body that never ends is not downloaded', async () => {
        let hopClosed: () => void = () => {}
        const closed = new Promise<'closed'>((resolve) => {
            hopClosed = () => resolve('closed')
        })
        await withServer(
            (request, response) => {
                if (request.url !== '/endless') return void response.end('done')
                response.writeHead(302, { location: '/done' })
                const writing = setInterval(() => response.write(Buffer.alloc(16_384)), 5)
                response.on('close', () => {
                    clearInterval(writing)
                    hopClosed()
                })
            },
            async (origin) => {
                const port = new URL(origin).port
                const { resolve } = resolver({ 'public.test': ['127.0.0.1'] })
                const transport = safeTransport({ policy: testPolicy, resolve })
                assert.equal((await send(transport, `http://public.test:${port}/endless`)).text, 'done')
                assert.equal(await Promise.race([closed, delay(1000, 'still open', { ref: false })]), 'closed')
            },
        )
    })

    test('stops after too many redirects, and decodes compressed bodies', async () => {
        await withServer(
            (request, response) => {
                if (request.url === '/gzip') {
                    response.writeHead(200, { 'content-encoding': 'gzip' })
                    response.end(gzipSync('compressed text'))
                    return
                }
                response.writeHead(302, { location: '/loop' })
                response.end()
            },
            async (origin) => {
                const port = new URL(origin).port
                const { resolve } = resolver({ 'public.test': ['127.0.0.1'] })
                const transport = safeTransport({ policy: testPolicy, resolve, maxRedirects: 3 })
                await assert.rejects(send(transport, `http://public.test:${port}/loop`), {
                    name: 'ConnectionError',
                    message: `The request to public.test:${port} was redirected more than 3 times.`,
                })
                assert.equal((await send(transport, `http://public.test:${port}/gzip`)).text, 'compressed text')
            },
        )
    })
})
