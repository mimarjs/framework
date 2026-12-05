import assert from 'node:assert/strict'
import { test } from 'node:test'
import { abort, abortIf, abortUnless, HttpError, MimarError, StartupError } from '../../src/errors/errors.ts'

test('MimarError carries a code, a status, context and a cause', () => {
    const cause = new Error('root')
    const error = new MimarError('E_EXAMPLE', 'Something is wrong.', { status: 409, context: { id: 1 }, cause })
    assert.equal(error.name, 'MimarError')
    assert.equal(error.code, 'E_EXAMPLE')
    assert.equal(error.status, 409)
    assert.deepEqual(error.context, { id: 1 })
    assert.equal(error.cause, cause)
    assert.ok(error instanceof Error)
})

test('a subclass is named after itself', () => {
    class CardDeclined extends MimarError {}
    assert.equal(new CardDeclined('E_CARD', 'Declined.').name, 'CardDeclined')
})

test('abort throws an HttpError with the standard reason phrase by default', () => {
    assert.throws(
        () => abort(404),
        (error: unknown) => {
            assert.ok(error instanceof HttpError)
            assert.equal(error.status, 404)
            assert.equal(error.message, 'Not Found')
            assert.equal(error.code, 'E_HTTP_404')
            return true
        },
    )
    assert.throws(
        () => abort(403, 'Only the author can do that.', { 'x-reason': 'author' }),
        (error: unknown) => {
            assert.ok(error instanceof HttpError)
            assert.equal(error.message, 'Only the author can do that.')
            assert.deepEqual(error.headers, { 'x-reason': 'author' })
            return true
        },
    )
})

test('abort refuses a status that is not an error', () => {
    assert.throws(() => abort(302), {
        code: 'E_INVALID_STATUS',
        message: 'abort() takes an error status from 400 to 599, not 302. Use a redirect or a response for other statuses.',
    })
})

test('abortIf and abortUnless', () => {
    assert.doesNotThrow(() => abortIf(false, 404))
    assert.throws(() => abortIf('yes', 404), { status: 404 })
    assert.doesNotThrow(() => abortUnless(1, 403))
    assert.throws(() => abortUnless(null, 403), { status: 403 })
})

test('StartupError lists every problem, numbered, with continuation lines indented', () => {
    const error = new StartupError([
        { code: 'E_ENV', message: 'APP_KEY is missing. Generate one with: npx mimar key:generate' },
        {
            code: 'E_ROUTE_CONFLICT',
            message: 'routes/web.ts registers two routes for GET /posts/{post}:\n  app/http/handlers/posts.ts show\nRemove one.',
        },
    ])
    assert.equal(
        error.message,
        [
            'Mimar could not start. 2 problems were found:',
            '',
            '  1. APP_KEY is missing. Generate one with: npx mimar key:generate',
            '  2. routes/web.ts registers two routes for GET /posts/{post}:',
            '       app/http/handlers/posts.ts show',
            '     Remove one.',
        ].join('\n'),
    )
    assert.equal(error.problems.length, 2)
    assert.equal(new StartupError([{ code: 'E', message: 'One.' }]).message, 'Mimar could not start. 1 problem was found:\n\n  1. One.')
})
