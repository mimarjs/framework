// Requests through the built-in fetch to a local server: bodies, query strings, headers and authentication, base URLs,
// responses, errors, timeouts, streaming, server-sent events, cancellation, tracing and pools.
import assert from 'node:assert/strict'
import diagnostics from 'node:diagnostics_channel'
import { describe, test } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { ConnectionError, HttpClientError, type HttpClientRequestEvent, HttpResponse, http, TimeoutError } from 'mimarjs/http-client'
import { openScope } from '../../src/scope/index.ts'
import { collectGarbage } from '../fixtures/gc.ts'
import { closedPort, echo, type Handler, inApp, json, withServer } from './support.ts'

interface Echo {
    method: string
    url: string
    headers: Record<string, string>
    body: string
}

describe('request bodies', () => {
    test('json is sent as application/json', async () => {
        await withServer(echo, async (origin) => {
            await inApp(async () => {
                const sent = await (await http.post(`${origin}/users`, { json: { name: 'Ada', tags: ['x'] } })).json<Echo>()
                assert.equal(sent.method, 'POST')
                assert.equal(sent.headers['content-type'], 'application/json')
                assert.deepEqual(JSON.parse(sent.body), { name: 'Ada', tags: ['x'] })
            })
        })
    })

    test('form is URL-encoded, skipping null and repeating arrays', async () => {
        await withServer(echo, async (origin) => {
            await inApp(async () => {
                const sent = await (
                    await http.put(`${origin}/users/1`, { form: { name: 'Ada L', role: null, tag: ['a', 'b'], admin: true } })
                ).json<Echo>()
                assert.equal(sent.headers['content-type'], 'application/x-www-form-urlencoded;charset=UTF-8')
                assert.equal(sent.body, 'name=Ada+L&tag=a&tag=b&admin=true')
            })
        })
    })

    test('multipart carries fields and files', async () => {
        await withServer(echo, async (origin) => {
            await inApp(async () => {
                const file = new File(['col1,col2\n'], 'report.csv', { type: 'text/csv' })
                const sent = await (
                    await http.post(`${origin}/upload`, { multipart: { title: 'Q3', report: file, count: 2 } })
                ).json<Echo>()
                assert.match(sent.headers['content-type']!, /^multipart\/form-data; boundary=/)
                assert.match(sent.body, /name="title"\r\n\r\nQ3\r\n/)
                assert.match(sent.body, /name="report"; filename="report.csv"\r\nContent-Type: text\/csv\r\n\r\ncol1,col2\n/)
                assert.match(sent.body, /name="count"\r\n\r\n2\r\n/)
            })
        })
    })

    test('a raw body is sent as text, bytes, a Blob or a stream, with its content type', async () => {
        await withServer(echo, async (origin) => {
            await inApp(async () => {
                const text = await (await http.post(origin, { body: 'hello' })).json<Echo>()
                assert.equal(text.body, 'hello')
                assert.equal(text.headers['content-type'], 'text/plain;charset=UTF-8')

                const bytes = await (
                    await http.post(origin, { body: new TextEncoder().encode('bytes'), contentType: 'application/octet-stream' })
                ).json<Echo>()
                assert.equal(bytes.body, 'bytes')
                assert.equal(bytes.headers['content-type'], 'application/octet-stream')

                const blob = await (await http.post(origin, { body: new Blob(['<x/>'], { type: 'application/xml' }) })).json<Echo>()
                assert.equal(blob.body, '<x/>')
                assert.equal(blob.headers['content-type'], 'application/xml')

                const stream = new ReadableStream<Uint8Array>({
                    start(controller) {
                        controller.enqueue(new TextEncoder().encode('one,'))
                        controller.enqueue(new TextEncoder().encode('two'))
                        controller.close()
                    },
                })
                const streamed = await (await http.patch(origin, { body: stream, contentType: 'text/csv' })).json<Echo>()
                assert.equal(streamed.body, 'one,two')
                assert.equal(streamed.headers['content-type'], 'text/csv')
            })
        })
    })
})

describe('query strings, headers and authentication', () => {
    test('query parameters are appended to the URL, keeping its own', async () => {
        await withServer(echo, async (origin) => {
            await inApp(async () => {
                const sent = await (
                    await http.get(`${origin}/search?q=a b`, { query: { per_page: 5, sort: undefined, tag: ['x', 'y z'], exact: false } })
                ).json<Echo>()
                assert.equal(sent.url, '/search?q=a+b&per_page=5&tag=x&tag=y+z&exact=false')
            })
        })
    })

    test('withToken, withBasicAuth, withHeaders and acceptJson set headers; a request header replaces the client one', async () => {
        await withServer(echo, async (origin) => {
            await inApp(async () => {
                const bearer = await (await http.withToken('secret').get(origin)).json<Echo>()
                assert.equal(bearer.headers.authorization, 'Bearer secret')

                const token = await (await http.withToken('abc', 'Token').get(origin)).json<Echo>()
                assert.equal(token.headers.authorization, 'Token abc')

                const basic = await (await http.withBasicAuth('ada@example.com', 'pässword').get(origin)).json<Echo>()
                assert.equal(basic.headers.authorization, `Basic ${Buffer.from('ada@example.com:pässword').toString('base64')}`)

                const client = http.withHeaders({ 'X-Tenant': 'acme', 'X-Locale': 'en' }).acceptJson()
                const sent = await (await client.get(origin, { headers: { 'x-locale': 'fr' } })).json<Echo>()
                assert.equal(sent.headers['x-tenant'], 'acme')
                assert.equal(sent.headers['x-locale'], 'fr')
                assert.equal(sent.headers.accept, 'application/json')
            })
        })
    })

    test('clients are immutable: a modifier leaves the client it was called on unchanged', async () => {
        await withServer(echo, async (origin) => {
            await inApp(async () => {
                const base = http.withHeaders({ 'x-a': '1' })
                const extended = base.withHeaders({ 'x-b': '2' })
                const fromBase = await (await base.get(origin)).json<Echo>()
                const fromExtended = await (await extended.get(origin)).json<Echo>()
                assert.equal(fromBase.headers['x-b'], undefined)
                assert.equal(fromExtended.headers['x-a'], '1')
                assert.equal(fromExtended.headers['x-b'], '2')
            })
        })
    })

    test('a base URL is joined with relative URLs, path included; an absolute URL ignores it', async () => {
        await withServer(echo, async (origin) => {
            await inApp(async () => {
                const api = http.baseUrl(`${origin}/api/v2/`)
                assert.equal((await (await api.get('/users')).json<Echo>()).url, '/api/v2/users')
                assert.equal((await (await api.get('users?page=2')).json<Echo>()).url, '/api/v2/users?page=2')
                assert.equal((await (await api.get(`${origin}/elsewhere`)).json<Echo>()).url, '/elsewhere')
            })
        })
    })
})

describe('responses', () => {
    test('status, ok, headers and the final URL after a redirect; the body can be read more than once', async () => {
        const handler: Handler = (request, response) => {
            if (request.url === '/old') {
                response.writeHead(302, { location: '/new' })
                response.end()
                return
            }
            json(response, { moved: true }, 201, { 'x-request-id': 'r-1' })
        }
        await withServer(handler, async (origin) => {
            await inApp(async () => {
                const response = await http.get(`${origin}/old`)
                assert.ok(response instanceof HttpResponse)
                assert.equal(response.status, 201)
                assert.equal(response.ok, true)
                assert.equal(response.headers.get('x-request-id'), 'r-1')
                assert.equal(response.url, `${origin}/new`)
                assert.deepEqual(await response.json(), { moved: true })
                assert.equal(await response.text(), '{"moved":true}')
                assert.equal((await response.bytes()).byteLength, 14)
            })
        })
    })

    test('a body read after a garbage collection is all there', async () => {
        // Fetch cancels the unread body of a Response that is collected, so the response keeps it until the body is read.
        await withServer(
            (request, response) => void response.end(request.url),
            async (origin) => {
                await inApp(async () => {
                    const response = await http.get(`${origin}/later`)
                    await collectGarbage()
                    assert.equal(await response.text(), '/later')
                })
            },
        )
    })

    test('json() on a body that is not JSON says so', async () => {
        await withServer(
            (_request, response) => void response.end('<html>'),
            async (origin) => {
                await inApp(async () => {
                    const response = await http.get(`${origin}/page?key=secret`)
                    await assert.rejects(response.json(), {
                        code: 'E_HTTP_CLIENT_INVALID_JSON',
                        message: `The response from ${origin}/page is not JSON: Unexpected token '<', "<html>" is not valid JSON. Read it with text() instead.`,
                    })
                })
            },
        )
    })

    test('a 4xx or 5xx response resolves; throw() on the client or the response rejects with HttpClientError', async () => {
        await withServer(
            (_request, response) => json(response, { message: 'Not found' }, 404),
            async (origin) => {
                await inApp(async () => {
                    const response = await http.get(`${origin}/users/9?token=secret`)
                    assert.equal(response.status, 404)
                    assert.equal(response.ok, false)
                    assert.throws(() => response.throw(), {
                        name: 'HttpClientError',
                        code: 'E_HTTP_CLIENT_STATUS',
                        message: `The GET request to ${origin}/users/9 returned 404 Not Found`,
                    })
                    await response.text()
                    assert.throws(() => response.throw(), {
                        message: `The GET request to ${origin}/users/9 returned 404 Not Found: {"message":"Not found"}`,
                    })

                    const error = await http
                        .throw()
                        .delete(`${origin}/users/9`)
                        .then(
                            () => assert.fail('expected a rejection'),
                            (failure: unknown) => failure,
                        )
                    assert.ok(error instanceof HttpClientError)
                    assert.equal(error.message, `The DELETE request to ${origin}/users/9 returned 404 Not Found: {"message":"Not found"}`)
                    assert.equal(error.status, undefined, 'it renders as 500, not as the other service’s status')
                    assert.deepEqual(await error.response.json(), { message: 'Not found' })

                    const headed = await http
                        .throw()
                        .head(origin)
                        .catch((failure: unknown) => failure)
                    assert.ok(headed instanceof HttpClientError, 'a HEAD request that gets 404 rejects too')
                })
            },
        )
    })

    test('a host that cannot be reached rejects with ConnectionError', async () => {
        const port = await closedPort()
        await inApp(async () => {
            await assert.rejects(http.get(`http://127.0.0.1:${port}/health?key=k`), (error: unknown) => {
                assert.ok(error instanceof ConnectionError)
                assert.equal(error.code, 'E_HTTP_CLIENT_CONNECTION')
                assert.equal(
                    error.message,
                    `The GET request to http://127.0.0.1:${port}/health failed: connect ECONNREFUSED 127.0.0.1:${port}.`,
                )
                return true
            })
        })
    })
})

describe('timeouts', () => {
    test('a request slower than its timeout rejects with TimeoutError', async () => {
        await withServer(
            async (_request, response) => {
                await wait(2000)
                response.end('late')
            },
            async (origin) => {
                await inApp(async () => {
                    const started = performance.now()
                    await assert.rejects(http.timeout('100ms').get(`${origin}/slow`), (error: unknown) => {
                        assert.ok(error instanceof TimeoutError)
                        assert.ok(error instanceof ConnectionError)
                        assert.equal(error.message, `The GET request to ${origin}/slow did not finish within 100ms.`)
                        return true
                    })
                    assert.ok(performance.now() - started < 1500)
                    await assert.rejects(http.get(`${origin}/slow`, { timeout: '50ms' }), { code: 'E_HTTP_CLIENT_TIMEOUT' })
                })
            },
        )
    })

    test('the timeout covers reading the body', async () => {
        await withServer(
            async (_request, response) => {
                response.writeHead(200)
                response.write('part')
                await wait(2000)
                response.end('rest')
            },
            async (origin) => {
                await inApp(async () => {
                    const response = await http.timeout('150ms').get(origin)
                    await assert.rejects(response.text(), {
                        code: 'E_HTTP_CLIENT_TIMEOUT',
                        message: `The GET request to ${origin}/ did not finish within 150ms.`,
                    })
                })
            },
        )
    })
})

describe('streaming', () => {
    test('stream() reads the body as it arrives; the timeout is the wait between pieces', async () => {
        await withServer(
            async (_request, response) => {
                response.writeHead(200, { 'content-type': 'text/plain' })
                for (const piece of ['a', 'b', 'c', 'd']) {
                    response.write(piece)
                    await wait(80)
                }
                response.end()
            },
            async (origin) => {
                await inApp(async () => {
                    // Four pieces 80ms apart take longer than 200ms in all, but no wait between pieces does.
                    const response = await http.timeout('200ms').get(origin)
                    let text = ''
                    for await (const chunk of response.stream()) text += new TextDecoder().decode(chunk)
                    assert.equal(text, 'abcd')
                    await assert.rejects(response.text(), { code: 'E_HTTP_CLIENT_BODY_USED' })
                })
            },
        )
    })

    test('a stream that stops sending fails with TimeoutError', async () => {
        await withServer(
            async (_request, response) => {
                response.writeHead(200)
                response.write('first')
                await wait(2000)
                response.end()
            },
            async (origin) => {
                await inApp(async () => {
                    const response = await http.timeout('100ms').get(origin)
                    const reader = response.stream().getReader()
                    assert.equal(new TextDecoder().decode((await reader.read()).value), 'first')
                    await assert.rejects(reader.read(), {
                        code: 'E_HTTP_CLIENT_TIMEOUT',
                        message: `The response from ${origin}/ sent nothing for 100ms.`,
                    })
                })
            },
        )
    })

    test('events() yields each server-sent event once it is complete', async () => {
        await withServer(
            async (_request, response) => {
                response.writeHead(200, { 'content-type': 'text/event-stream' })
                response.write('data: {"delta":"Hel"}\n\n')
                await wait(10)
                response.write('event: done\ndata: [DONE]\n\n')
                response.end()
            },
            async (origin) => {
                await inApp(async () => {
                    const seen: string[] = []
                    for await (const event of (await http.post(`${origin}/chat`, { json: { stream: true } })).events()) {
                        seen.push(event.event === 'message' ? event.json<{ delta: string }>().delta : `${event.event}:${event.data}`)
                    }
                    assert.deepEqual(seen, ['Hel', 'done:[DONE]'])
                })
            },
        )
    })
})

describe('the unit of work', () => {
    test('a request is cancelled when its unit of work ends, and the other server sees the connection close', async () => {
        let closed = false
        await withServer(
            async (request, response) => {
                request.socket.on('close', () => {
                    closed = true
                })
                await wait(2000)
                response.end()
            },
            async (origin, received) => {
                await inApp(async (app) => {
                    const controller = new AbortController()
                    const handle = openScope(app.app, 'request', { signal: controller.signal })
                    const pending = handle.run(() => http.get(`${origin}/slow`))
                    while (received.length === 0) await wait(5)
                    controller.abort(new Error('the visitor left'))
                    await assert.rejects(pending, {
                        name: 'ConnectionError',
                        code: 'E_HTTP_CLIENT_CANCELLED',
                        message: `The GET request to ${origin}/slow was cancelled: the unit of work it belongs to has ended.`,
                    })
                    await handle.finish()
                    for (let tries = 0; !closed && tries < 100; tries++) await wait(10)
                    assert.ok(closed)
                })
            },
        )
    })
})

describe('mimar:httpClient.request', () => {
    test('each attempt is published; a start subscriber can add traceparent, and the event gets the status', async () => {
        const channel = diagnostics.tracingChannel<HttpClientRequestEvent>('mimar:httpClient.request')
        const seen: string[] = []
        const traceparent = '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01'
        const handlers = {
            start: (event: HttpClientRequestEvent) => {
                event.headers.set('traceparent', traceparent)
                seen.push(`start ${event.method} ${event.url} attempt ${event.attempt}`)
            },
            end: () => {},
            asyncStart: () => {},
            asyncEnd: (event: HttpClientRequestEvent) => void seen.push(`end ${event.status}`),
            error: () => {},
        }
        channel.subscribe(handlers)
        try {
            await withServer(echo, async (origin, received) => {
                await inApp(async () => {
                    await http.get(`${origin}/a`)
                })
                assert.equal(received[0]!.headers.traceparent, traceparent)
                assert.deepEqual(seen, [`start GET ${origin}/a attempt 1`, 'end 200'])
            })
        } finally {
            channel.unsubscribe(handlers)
        }
    })
})

describe('http.pool()', () => {
    test('runs requests concurrently up to the limit and returns their results in order', async () => {
        let running = 0
        let most = 0
        await withServer(
            async (request, response) => {
                running++
                most = Math.max(most, running)
                await wait(30)
                running--
                response.end(request.url)
            },
            async (origin) => {
                await inApp(async () => {
                    const paths = ['/1', '/2', '/3', '/4', '/5']
                    const responses = await http.pool(
                        paths.map((path) => () => http.get(`${origin}${path}`)),
                        { concurrency: 2 },
                    )
                    assert.deepEqual(await Promise.all(responses.map((response) => response.text())), paths)
                    assert.equal(most, 2)

                    const [user, count] = await http.pool([() => http.get(`${origin}/u`).then((r) => r.text()), async () => 3])
                    assert.equal(user, '/u')
                    assert.equal(count, 3)
                })
            },
        )
    })

    test('the first failure is thrown', async () => {
        const port = await closedPort()
        await inApp(async () => {
            await assert.rejects(http.pool([() => http.get(`http://127.0.0.1:${port}/`), async () => 1]), { name: 'ConnectionError' })
            assert.throws(() => http.pool([], { concurrency: 0 }), {
                code: 'E_HTTP_CLIENT_POOL',
                message: 'http.pool() needs a concurrency of at least 1, not 0.',
            })
        })
    })
})

describe('mistakes are thrown at the call', () => {
    test('URLs, bodies, options and the scope', async () => {
        assert.throws(() => http.get('https://example.com'), {
            code: 'E_OUTSIDE_SCOPE',
            message:
                'http.get() was called outside an application scope. Call it inside a request, command, job or test, or wrap the call in app.scope(() => ...).',
        })
        await inApp(async () => {
            assert.throws(() => http.get('/users'), {
                code: 'E_HTTP_CLIENT_INVALID_URL',
                message: `"/users" is not an absolute http or https URL. Give a full URL, or start from http.baseUrl('https://…').`,
            })
            assert.throws(() => http.get('ftp://example.com/file'), {
                message: 'Only http and https URLs can be requested, not "ftp://example.com/file".',
            })
            assert.throws(() => http.baseUrl('example.com'), {
                message: 'http.baseUrl() needs an absolute http or https URL, not "example.com".',
            })
            assert.throws(() => http.post('https://example.com', { json: {}, form: {} } as never), {
                code: 'E_HTTP_CLIENT_BODY',
                message: 'A request has one body, but this POST request gives json and form. Keep one of them.',
            })
            assert.throws(() => http.post('https://example.com', { json: () => 1 }), {
                message: 'The json body of this POST request cannot be written as JSON. Give an object, an array or a value.',
            })
            assert.throws(() => http.withHeaders({ 'x-bad': 'a\nb' }), { code: 'E_HTTP_CLIENT_HEADER' })
            assert.throws(() => http.retry(0), { message: 'retry() needs a number of attempts of at least 1, not 0.' })
            assert.throws(() => http.timeout('0s'), { message: 'timeout() needs a duration longer than zero.' })
            assert.throws(() => http.safe({ maxResponseSize: '10 megabytes' as never }), {
                message: "safe() needs a size such as '10mb' or a number of bytes, not 10 megabytes.",
            })
            const stream = new ReadableStream<Uint8Array>()
            assert.throws(() => http.retry(2).post('https://example.com', { body: stream }), {
                code: 'E_HTTP_CLIENT_RETRY',
                message:
                    'This POST request sends a stream, which can be read only once, so it cannot be retried. Send bytes or a Blob, or remove retry().',
            })
        })
    })
})

test('a client built outside any scope sends from the scope it is used in', async () => {
    const github = http.baseUrl('https://api.github.com').acceptJson()
    await inApp(async () => {
        const outgoing = http.fake({ 'api.github.com/*': http.response({ login: 'octocat' }) })
        assert.deepEqual(await (await github.get('/users/octocat')).json(), { login: 'octocat' })
        outgoing.assertSent(
            (request) => request.url === 'https://api.github.com/users/octocat' && request.hasHeader('accept', 'application/json'),
        )
    })
})
