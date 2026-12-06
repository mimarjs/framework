// The HTTP client's types: one body per request, no body on GET and HEAD, what json() and pool() return, the retry
// condition's arguments, and fake routes.
import type { HttpClient, HttpResponse, RecordedRequest, ServerSentEvent } from '../../src/http-client/index.ts'
import { http } from '../../src/http-client/index.ts'
import { assertTrue, type Equal } from '../../src/support/index.ts'

interface GitHubUser {
    login: string
}

async function check() {
    const response = await http.get('https://api.github.com/users/octocat', {
        query: { per_page: 5, tags: ['a', 'b'], skip: null },
        timeout: '5s',
    })
    assertTrue<Equal<typeof response, HttpResponse>>()
    const user = await response.json<GitHubUser>()
    assertTrue<Equal<typeof user, GitHubUser>>()
    const unknown = await response.json()
    assertTrue<Equal<typeof unknown, unknown>>()
    assertTrue<Equal<typeof response.status, number>>()
    assertTrue<Equal<ReturnType<typeof response.stream>, ReadableStream<Uint8Array>>>()
    for await (const event of response.events()) assertTrue<Equal<typeof event, ServerSentEvent>>()

    // One body per request.
    await http.post('https://example.com', { json: { name: 'x' } })
    await http.post('https://example.com', { form: { name: 'x', admin: true } })
    await http.post('https://example.com', { multipart: { avatar: new Blob(['x']), name: 'x' } })
    await http.put('https://example.com', { body: new Uint8Array(), contentType: 'application/octet-stream' })
    // @ts-expect-error a request has one body
    await http.post('https://example.com', { json: {}, form: {} })
    // @ts-expect-error contentType goes with a raw body only
    await http.post('https://example.com', { json: {}, contentType: 'text/plain' })
    // @ts-expect-error GET sends no body
    await http.get('https://example.com', { json: {} })
    // @ts-expect-error HEAD sends no body
    await http.head('https://example.com', { body: 'x' })
    // @ts-expect-error a query value is text, a number, a boolean or a list of them
    await http.get('https://example.com', { query: { nested: { a: 1 } } })
    // @ts-expect-error durations are typed: a bare number of milliseconds is not one
    await http.get('https://example.com', { timeout: 5000 })

    // Modifiers return clients; the retry condition sees the error and the response, if one arrived.
    const github: HttpClient = http
        .baseUrl('https://api.github.com')
        .withToken('t')
        .acceptJson()
        .timeout('5s')
        .retry(3, '200ms', {
            when: (error, failed) => {
                assertTrue<Equal<typeof error, Error>>()
                assertTrue<Equal<typeof failed, HttpResponse | null>>()
                return failed?.status === 429 || !failed
            },
        })
        .throw()
    await github.get('/user/repos')
    http.safe({ maxResponseSize: '2mb' })
    // @ts-expect-error sizes are typed
    http.safe({ maxResponseSize: '2 megabytes' })

    // pool() returns each function's result, in order.
    const [repo, count] = await http.pool([() => github.get('/repos/x'), async () => 3])
    assertTrue<Equal<typeof repo, HttpResponse>>()
    assertTrue<Equal<typeof count, number>>()
    const many = await http.pool(
        ['a', 'b'].map((name) => () => github.get(`/users/${name}`)),
        { concurrency: 2 },
    )
    assertTrue<Equal<typeof many, HttpResponse[]>>()
    // A function that reads the body keeps the body's type.
    const [profile, total] = await http.pool([
        () => github.get('/user').then((response) => response.json<GitHubUser>()),
        () => github.get('/count').then(async (response) => (await response.json<{ total: number }>()).total),
    ])
    assertTrue<Equal<typeof profile, GitHubUser>>()
    assertTrue<Equal<typeof total, number>>()

    // Fake routes: responses, sequences, failed connections and functions of the request.
    const outgoing = http.fake({
        'api.github.com/*': http.response({ login: 'octocat' }),
        'api.stripe.com/*': http.sequence([http.response({}, 500), http.failedConnection()], { whenEmpty: http.response({ id: 'ch_1' }) }),
        '*': (request) => {
            assertTrue<Equal<typeof request, RecordedRequest>>()
            return http.response({ echoed: request.url })
        },
    })
    outgoing.preventStrayRequests().assertSent((request) => request.method === 'POST')
    // @ts-expect-error a route answers with http.response(), a sequence, a failed connection or a function
    http.fake({ '*': { status: 200 } })
}

void check
