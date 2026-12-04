import assert from 'node:assert/strict'
import { route } from 'mimar/routing'
import * as greetings from 'app/http/handlers/greetings'
import { test } from 'app/tests/setup'

const key = { 'x-api-key': 'test-key' }

test('a client adds a greeting and reads it back', async (app) => {
    const created = await app.post('/api/greetings', { json: { name: 'Ada' }, headers: key })
    created.assertCreated().assertJsonPath('data.message', 'Hello, Ada!').assertHeader('location', '/api/greetings/1')

    ;(await app.get('/api/greetings/1')).assertOk().assertJson({ data: { id: 1, name: 'Ada' } })
    ;(await app.get('/api/greetings')).assertOk().assertJsonPath('data.0.name', 'Ada')
    assert.equal(route(greetings.show, { greeting: 1 }), '/api/greetings/1')
})

test('adding and removing need the API key', async (app) => {
    ;(await app.post('/api/greetings', { json: { name: 'Ada' } }))
        .assertUnauthorized()
        .assertJson({ message: 'A valid X-Api-Key header is required.' })
    ;(await app.delete('/api/greetings/1', { headers: { 'x-api-key': 'wrong' } })).assertUnauthorized()
})

test('invalid input is refused', async (app) => {
    ;(await app.post('/api/greetings', { json: { name: '' }, headers: key })).assertUnprocessable()
    ;(await app.post('/api/greetings', { body: '{"name":', headers: { ...key, 'content-type': 'application/json' } })).assertStatus(400)
})

test('a greeting that does not exist is a 404, and a mangled id too', async (app) => {
    ;(await app.get('/api/greetings/99')).assertNotFound().assertJson({ message: 'There is no such greeting.' })
    ;(await app.get('/api/greetings/abc')).assertNotFound()
    ;(await app.delete('/api/greetings/99', { headers: key })).assertNotFound()
})

test('removing a greeting', async (app) => {
    await app.post('/api/greetings', { json: { name: 'Ada' }, headers: key })
    ;(await app.delete('/api/greetings/1', { headers: key })).assertNoContent()
    ;(await app.get('/api/greetings/1')).assertNotFound()
})

test('the store is full at its configured capacity', async (app) => {
    for (const name of ['a', 'b', 'c']) (await app.post('/api/greetings', { json: { name }, headers: key })).assertCreated()
    ;(await app.post('/api/greetings', { json: { name: 'd' }, headers: key })).assertStatus(409)
})

test('each test has its own application: nothing is left from the last one', async (app) => {
    ;(await app.get('/api/greetings')).assertOk().assertExactJson({ data: [] })
})

test('the time comes from the application clock', async (app) => {
    app.freezeTime(Temporal.Instant.from('2026-12-04T23:30:00Z'))
    ;(await app.get('/api/time')).assertOk().assertExactJson({ now: '2026-12-04T23:30:00Z', today: '2026-12-04' })
    app.travel('1 hour')
    ;(await app.get('/api/time')).assertJsonPath('today', '2026-12-05')
})

test('the health route and unknown paths', async (app) => {
    ;(await app.get('/up')).assertOk().assertExactJson({ status: 'up' })
    ;(await app.get('/api/nothing')).assertNotFound()
    ;(await app.put('/api/greetings')).assertStatus(405).assertHeader('allow', 'GET, POST, HEAD, OPTIONS')
})

test('the greet command keeps its greeting', async (app) => {
    ;(await app.command('greet Ada --shout')).assertSuccessful().assertOutputContains('HELLO, ADA!')
    ;(await app.get('/api/greetings')).assertJsonPath('data.0.name', 'Ada')
})

test('route:list shows the five routes', async (app) => {
    const routes = JSON.parse((await app.command('route:list --json')).output) as {
        methods: string[]
        path: string
        middleware: string[]
    }[]
    assert.deepEqual(
        routes.map((row) => `${row.methods.join('|')} ${row.path} ${row.middleware.join(',')}`.trim()),
        [
            'GET /api/greetings',
            'POST /api/greetings requireApiKey',
            'DELETE /api/greetings/{greeting} requireApiKey',
            'GET /api/greetings/{greeting}',
            'GET /api/time',
        ],
    )
})
