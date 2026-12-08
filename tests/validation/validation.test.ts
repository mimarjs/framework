import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { Container } from '../../src/container/index.ts'
import { Password } from '../../src/hash/index.ts'
import { HttpKernel, type HttpRequest, json } from '../../src/http/index.ts'
import { type Router, RouterRecorder, RouteTable } from '../../src/routing/index.ts'
import { openScope, userSlot } from '../../src/scope/index.ts'
import { systemClock } from '../../src/support/index.ts'
import { anyone, authenticated, input, ValidationError, validate, validateQuery } from '../../src/validation/input.ts'
import { type AnyRule, v } from '../../src/validation/rules.ts'
import type { StandardSchemaV1 } from '../../src/validation/standard.ts'

async function errorsOf(promise: Promise<unknown>): Promise<Record<string, readonly string[]>> {
    try {
        await promise
    } catch (error) {
        if (error instanceof ValidationError) return { ...error.errors }
        throw error
    }
    return {}
}

async function check(rule: AnyRule, value: unknown, source: 'json' | 'form' | 'data' = 'data') {
    const run = input({ field: rule }).authorize(anyone)
    try {
        return {
            ok: true as const,
            value: ((await run.validate(value === undefined ? {} : { field: value }, source)) as { field?: unknown }).field,
        }
    } catch (error) {
        if (!(error instanceof ValidationError)) throw error
        return { ok: false as const, message: error.errors.field?.[0] ?? '' }
    }
}

describe('presence', () => {
    test('the four combinations of required and sometimes', async () => {
        const shape = {
            plain: v.string(),
            required: v.string().required(),
            sometimes: v.string().sometimes(),
            both: v.string().required().sometimes(),
        }
        assert.deepEqual(await validate(shape, { plain: '  ', required: 'x', sometimes: '', both: 'y' }), {
            plain: null,
            required: 'x',
            sometimes: null,
            both: 'y',
        })
        assert.deepEqual(await validate(shape, { required: 'x' }), { plain: null, required: 'x' })
        assert.deepEqual(await errorsOf(validate(shape, { required: ' ', both: null })), {
            required: ['The required field is required.'],
            both: ['The both field is required.'],
        })
    })

    test('conditional presence', async () => {
        const shape = {
            type: v.enum(['person', 'company']).required(),
            company: v.string().requiredIf('type', 'company'),
            reason: v.string().requiredWithout('company'),
            vat: v.string().prohibitedIf('type', 'person'),
            internal: v.string().excludeIf('type', 'person'),
        }
        assert.deepEqual(await errorsOf(validate(shape, { type: 'company' })), {
            company: ['The company field is required.'],
            reason: ['The reason field is required.'],
        })
        assert.deepEqual(await errorsOf(validate(shape, { type: 'person', reason: 'x', vat: 'GB1' })), {
            vat: ['The vat field is prohibited.'],
        })
        assert.deepEqual(await validate(shape, { type: 'person', reason: 'x', internal: 'drop me' }), {
            type: 'person',
            company: null,
            reason: 'x',
            vat: null,
        })
    })
})

describe('the rule catalogue', () => {
    const table: [string, AnyRule, unknown, unknown, string?][] = [
        // [name, rule, passing value (expected output), failing value, message]
        ['string', v.string(), 'text', 5, 'The field field must be a string.'],
        ['min', v.string().min(3), 'abc', 'ab', 'The field field must be at least 3 characters.'],
        ['max', v.string().max(3), 'abc', 'abcd', 'The field field must not be greater than 3 characters.'],
        ['length', v.string().length(2), 'ab', 'abc', 'The field field must be 2 characters.'],
        ['email', v.string().email(), 'a@b.test', 'a@b', 'The field field must be a valid email address.'],
        ['url', v.string().url(), 'https://example.test/x', 'ftp://x', 'The field field must be a valid URL.'],
        ['uuid', v.string().uuid(), '0190a4b2-7c3d-7e4f-8a9b-0c1d2e3f4a5b', 'nope', 'The field field must be a valid UUID.'],
        ['ulid', v.string().ulid(), '01HF7YAT00ABCDEFGHJKMNPQRS', 'nope', 'The field field must be a valid ULID.'],
        ['ip', v.string().ip(), '192.168.1.1', '999.1.1.1', 'The field field must be a valid IP address.'],
        ['alpha', v.string().alpha(), 'Çağrı', 'a1', 'The field field must only contain letters.'],
        ['alphaNum', v.string().alphaNum(), 'a1', 'a-1', 'The field field must only contain letters and numbers.'],
        [
            'alphaDash',
            v.string().alphaDash(),
            'a-1_b',
            'a b',
            'The field field must only contain letters, numbers, dashes, and underscores.',
        ],
        ['regex', v.string().regex(/^\d{3}$/), '123', '12', 'The field field format is invalid.'],
        ['startsWith', v.string().startsWith('x', 'y'), 'yes', 'no', 'The field field must start with one of the following: x, y.'],
        ['endsWith', v.string().endsWith('.pdf'), 'a.pdf', 'a.doc', 'The field field must end with one of the following: .pdf.'],
        ['in', v.string().in('a', 'b'), 'a', 'c', 'The selected field is invalid.'],
        ['notIn', v.string().notIn('admin'), 'ada', 'admin', 'The selected field is invalid.'],
        ['timezone', v.string().timezone(), 'Asia/Riyadh', 'Mars/Base', 'The field field must be a valid timezone.'],
        ['hexColor', v.string().hexColor(), '#ff8800', 'ff8800', 'The field field must be a valid hexadecimal color.'],
        ['json string', v.string().json(), '{"a":1}', '{a', 'The field field must be a valid JSON string.'],
        ['number', v.number(), 5, 'five', 'The field field must be a number.'],
        ['number min', v.number().min(1), 1, 0, 'The field field must be at least 1.'],
        ['number max', v.number().max(10), 10, 11, 'The field field must not be greater than 10.'],
        ['between', v.number().between(1, 5), 3, 6, 'The field field must be between 1 and 5.'],
        ['integer', v.number().integer(), 3, 3.5, 'The field field must be an integer.'],
        ['positive', v.number().positive(), 1, 0, 'The field field must be greater than 0.'],
        ['multipleOf', v.number().multipleOf(0.5), 1.5, 1.2, 'The field field must be a multiple of 0.5.'],
        ['digits', v.number().digits(4), 2026, 26, 'The field field must be 4 digits.'],
        ['boolean', v.boolean(), true, 'yes', 'The field field must be true or false.'],
        ['accepted', v.boolean().accepted(), true, false, 'The field field must be accepted.'],
        ['declined', v.boolean().declined(), false, true, 'The field field must be declined.'],
        ['enum', v.enum(['draft', 'published']), 'draft', 'deleted', 'The selected field is invalid.'],
        ['literal', v.literal('yes'), 'yes', 'no', 'The selected field is invalid.'],
        ['array', v.array(v.string()), ['a'], 'a', 'The field field must be a list.'],
        ['array min', v.array(v.string()).min(2), ['a', 'b'], ['a'], 'The field field must have at least 2 items.'],
        ['array max', v.array(v.string()).max(1), ['a'], ['a', 'b'], 'The field field must not have more than 1 items.'],
        ['distinct', v.array(v.string()).distinct(), ['a', 'b'], ['a', 'a'], 'The field field has a duplicate value.'],
        ['object', v.object({ a: v.string() }), { a: 'x' }, 'x', 'The field field must be a set of fields.'],
        ['record maxKeys', v.record(v.number()).maxKeys(1), { a: 1 }, { a: 1, b: 2 }, 'The field field must not have more than 1 entries.'],
        ['json', v.json<{ a: number }>(), '{"a":1}', '{a', 'The field field must be a valid JSON string.'],
    ]

    for (const [name, rule, passing, failing, message] of table) {
        test(name, async () => {
            const good = await check(rule.required(), passing)
            assert.equal(good.ok, true, `${name} should accept ${JSON.stringify(passing)}`)
            const bad = await check(rule.required(), failing)
            assert.equal(bad.ok, false, `${name} should refuse ${JSON.stringify(failing)}`)
            if (message !== undefined && !bad.ok) assert.equal(bad.message, message)
        })
    }

    test('dates, instants and times, compared with values and other fields', async () => {
        const date = await check(v.date().required(), '2026-12-04')
        assert.ok(date.ok && date.value instanceof Temporal.PlainDate)
        assert.equal((await check(v.date().required(), '2026-02-30')).ok, false)
        assert.equal((await check(v.instant().required(), '2026-12-04T10:00:00Z')).ok, true)
        assert.equal((await check(v.instant().required(), '2026-12-04T10:00:00')).ok, false)
        assert.equal((await check(v.time().required(), '23:59')).ok, true)
        const shape = { start: v.date().required(), end: v.date().required().after('start') }
        assert.deepEqual(await errorsOf(validate(shape, { start: '2026-12-04', end: '2026-12-01' })), {
            end: ['The end field must be a date after start.'],
        })
        assert.equal((await check(v.date().required().past(), '2000-01-01')).ok, true)
        assert.equal((await check(v.date().required().future(), '2000-01-01')).message, 'The field field must be a date in the future.')
    })

    test('passwords are Password objects, never trimmed, and checked for strength', async () => {
        const result = await check(v.password().required(), '  long enough  ')
        assert.ok(result.ok && result.value instanceof Password)
        assert.equal((result.value as Password).expose(), '  long enough  ')
        assert.equal((await check(v.password().required(), 'short')).message, 'The field field must be at least 8 characters.')
        // A later bound replaces the default: a sign-in form takes a password of any length.
        assert.equal((await check(v.password().required().min(1), 'x')).ok, true)
        assert.equal((await check(v.string().min(5).min(2), 'abc')).ok, true)
        assert.equal((await check(v.string().max(2).max(5), 'abcd')).ok, true)
        assert.equal((await check(v.number().min(1).max(10).min(3), 2)).message, 'The field field must be at least 3.')
        assert.equal(
            (await check(v.password().required().mixedCase(), 'all lower case')).message,
            'The field field must contain at least one uppercase and one lowercase letter.',
        )
        assert.equal(
            (await check(v.password().required().numbers(), 'no numbers here')).message,
            'The field field must contain at least one number.',
        )
        assert.equal(
            (await check(v.password().required().symbols(), 'NoSymbols123')).message,
            'The field field must contain at least one symbol.',
        )
        const confirmed = { password: v.password().required().confirmed() }
        assert.deepEqual(await errorsOf(validate(confirmed, { password: 'correct horse', passwordConfirmation: 'wrong horse' })), {
            password: ['The password field confirmation does not match.'],
        })
    })

    test('cross-field comparisons', async () => {
        const shape = {
            min: v.number().required(),
            max: v.number().required().gt('min'),
            other: v.string().different('name'),
            name: v.string(),
        }
        assert.deepEqual(await errorsOf(validate(shape, { min: 5, max: 5, name: 'a', other: 'a' })), {
            max: ['The max field must be greater than the min field.'],
            other: ['The other field and name must be different.'],
        })
    })

    test('transforms, labels, custom checks and messages', async () => {
        assert.deepEqual(await check(v.string().required().lowercase(), ' ADA@EXAMPLE.TEST '), { ok: true, value: 'ada@example.test' })
        assert.deepEqual(await check(v.string().required().trim(false), '  x '), { ok: true, value: '  x ' })
        assert.equal((await check(v.string().required().label('your name'), '')).message, 'The your name field is required.')
        assert.equal(
            (
                await check(
                    v
                        .string()
                        .required()
                        .check((value) => (value === 'admin' ? 'That name is taken.' : undefined)),
                    'admin',
                )
            ).message,
            'That name is taken.',
        )
        assert.equal(
            (
                await check(
                    v
                        .string()
                        .required()
                        .check(async () => 'No.'),
                    'x',
                )
            ).message,
            'No.',
        )
        assert.equal((await check(v.string().required().message('Give it a title.'), '')).message, 'Give it a title.')
        assert.equal((await check(v.string().required().max(2).message({ max: 'Too long.' }), 'abc')).message, 'Too long.')
    })
})

describe('shapes', () => {
    test('unknown keys are dropped, at every level', async () => {
        const shape = {
            title: v.string(),
            meta: v.object({ canonical: v.string() }),
            items: v.array(v.object({ name: v.string().required() })),
        }
        const result = await validate(shape, {
            title: 'x',
            isAdmin: true,
            meta: { canonical: 'c', evil: 1 },
            items: [{ name: 'a', price: 0 }],
        })
        assert.deepEqual(result, { title: 'x', meta: { canonical: 'c' }, items: [{ name: 'a' }] })
    })

    test('errors in nested values have dotted paths with indexes', async () => {
        const shape = { items: v.array(v.object({ name: v.string().required() })).required(), tags: v.array(v.string().max(3)) }
        assert.deepEqual(await errorsOf(validate(shape, { items: [{ name: 'a' }, {}], tags: ['ok', 'too long'] })), {
            'items.1.name': ['The items.1.name field is required.'],
            'tags.1': ['The tags.1 field must not be greater than 3 characters.'],
        })
    })

    test('form and query input is coerced from text; JSON is taken as sent', async () => {
        const shape = { count: v.number().required(), active: v.boolean().required() }
        assert.deepEqual(await input(shape).authorize(anyone).validate({ count: '5', active: 'on' }, 'form'), { count: 5, active: true })
        assert.deepEqual(await errorsOf(input(shape).authorize(anyone).validate({ count: '5', active: 'on' }, 'json')), {
            count: ['The count field must be a number.'],
            active: ['The active field must be true or false.'],
        })
    })

    test('the summary message counts the other errors, like Laravel', async () => {
        try {
            await validate({ a: v.string().required(), b: v.string().required(), c: v.string().required() }, {})
            assert.fail('expected a failure')
        } catch (error) {
            assert.equal((error as Error).message, 'The a field is required. (and 2 more errors)')
        }
    })

    test('refine adds cross-field failures; input messages override by field and rule; stopOnFirstFailure stops', async () => {
        const base = input({ from: v.number().required(), to: v.number().required() })
        const refined = base
            .refine((values) => (values.to < values.from ? { to: 'The end comes before the start.' } : undefined))
            .authorize(anyone)
        assert.deepEqual(await errorsOf(refined.validate({ from: 5, to: 1 })), { to: ['The end comes before the start.'] })
        const custom = input({ title: v.string().required() }).messages({ 'title.required': 'Every post needs a title.' }).authorize(anyone)
        assert.deepEqual(await errorsOf(custom.validate({})), { title: ['Every post needs a title.'] })
        const first = input({ a: v.string().required(), b: v.string().required() }).stopOnFirstFailure().authorize(anyone)
        assert.deepEqual(Object.keys(await errorsOf(first.validate({}))), ['a'])
    })

    test('query strings: invalid optional fields become null, invalid required ones are a 400', async () => {
        const shape = { page: v.number().integer().min(1), search: v.string(), tags: v.array(v.string()) }
        assert.deepEqual(await validateQuery(shape, new URLSearchParams('page=2&search=x&tags[]=a&tags[]=b&evil=1')), {
            page: 2,
            search: 'x',
            tags: ['a', 'b'],
        })
        assert.deepEqual(await validateQuery(shape, new URLSearchParams('page=abc')), { page: null, search: null, tags: null })
        await assert.rejects(validateQuery({ page: v.number().required() }, new URLSearchParams('page=x')), { status: 400 })
    })
})

describe('Standard Schema', () => {
    test('a Mimar rule works where a Standard Schema is expected', async () => {
        const schema: StandardSchemaV1 = v.string().required().email()
        assert.deepEqual(await schema['~standard'].validate('a@b.test'), { value: 'a@b.test' })
        const failure = await schema['~standard'].validate('nope')
        assert.ok(failure.issues !== undefined)
        assert.equal(failure.issues[0]?.message, 'The value field must be a valid email address.')
    })

    test('any Standard Schema works as an input', async () => {
        const zodLike: StandardSchemaV1<unknown, { name: string }> = {
            '~standard': {
                version: 1,
                vendor: 'test',
                validate: (value) =>
                    typeof (value as { name?: unknown })?.name === 'string'
                        ? { value: { name: (value as { name: string }).name } }
                        : { issues: [{ message: 'Name is required', path: ['name'] }] },
            },
        }
        const external = input(zodLike).authorize(anyone)
        assert.deepEqual(await external.validate({ name: 'Ada' }), { name: 'Ada' })
        assert.deepEqual(await errorsOf(external.validate({})), { name: ['Name is required'] })
    })
})

describe('through a request', () => {
    function server(routes: (route: Router) => void, group: 'web' | 'api' = 'web') {
        const recorder = new RouterRecorder(group, group === 'api' ? '/api' : '')
        routes(recorder)
        const container = new Container()
        const app = {
            environment: 'testing',
            clock: systemClock,
            timeZone: 'UTC',
            resolve: container.resolve.bind(container),
            report: () => {},
        }
        const kernel = new HttpKernel({
            app,
            matcher: new RouteTable(recorder.definitions),
            middleware: { global: [], web: [], api: [] },
            errors: { render: async () => null, report: () => {}, debug: false },
            trustedProxies: [],
            appUrl: 'http://localhost',
        })
        return (path: string, init: RequestInit) => kernel.fetch(new Request(`http://app.test${path}`, init))
    }

    const StorePost = input({ title: v.string().required().max(10), tags: v.array(v.string()).max(2), count: v.number() }).authorize(anyone)
    const store = async (request: HttpRequest) => json(await request.validate(StorePost))

    test('JSON bodies are validated as sent', async () => {
        const call = server((route) => route.post('/posts', store))
        const response = await call('/posts', {
            method: 'POST',
            headers: { 'content-type': 'application/json', accept: 'application/json' },
            body: JSON.stringify({ title: 'Hi', tags: ['a'], count: 2, isAdmin: true }),
        })
        assert.deepEqual(await response.json(), { title: 'Hi', tags: ['a'], count: 2 })
    })

    test('form bodies use bracket notation and are coerced', async () => {
        const call = server((route) => route.post('/posts', store))
        const response = await call('/posts', {
            method: 'POST',
            headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
            body: 'title=Hi&tags[]=a&tags[]=b&count=3',
        })
        assert.deepEqual(await response.json(), { title: 'Hi', tags: ['a', 'b'], count: 3 })
    })

    test('constructor and prototype are fields like any other, in JSON and forms; __proto__ is refused', async () => {
        const Product = input({
            constructor: v.string(),
            prototype: v.string(),
            meta: v.record(v.string()),
            parts: v.object({ constructor: v.string() }),
        }).authorize(anyone)
        const call = server((route) => route.post('/products', async (request) => json(await request.validate(Product))))
        const send = (type: string, body: string) =>
            call('/products', { method: 'POST', headers: { 'content-type': type, accept: 'application/json' }, body })
        const expected = { constructor: 'Ada', prototype: 'v1', meta: { constructor: 'x', prototype: 'y' }, parts: { constructor: 'z' } }
        const fromJson = await send('application/json', JSON.stringify(expected))
        assert.deepEqual(await fromJson.json(), expected)
        const fromForm = await send(
            'application/x-www-form-urlencoded',
            'constructor=Ada&prototype=v1&meta[constructor]=x&meta[prototype]=y&parts[constructor]=z',
        )
        assert.deepEqual(await fromForm.json(), expected)
        // a field that was not sent is absent, not the constructor every object inherits
        assert.deepEqual(await (await send('application/json', '{}')).json(), {
            constructor: null,
            prototype: null,
            meta: null,
            parts: null,
        })
        assert.equal((await send('application/json', '{"meta":{"__proto__":{"x":"1"}}}')).status, 400)
        assert.equal((await send('application/x-www-form-urlencoded', 'meta[__proto__][x]=1')).status, 400)
        assert.equal(({} as Record<string, unknown>).x, undefined)
        assert.equal(Object.prototype.constructor, Object)
    })

    test("failures: 422 JSON in Laravel's shape for API clients, back to the form for browsers", async () => {
        const call = server((route) => route.post('/posts', store))
        const asJson = await call('/posts', {
            method: 'POST',
            headers: { 'content-type': 'application/json', accept: 'application/json' },
            body: '{"title":""}',
        })
        assert.equal(asJson.status, 422)
        assert.deepEqual(await asJson.json(), {
            message: 'The title field is required.',
            errors: { title: ['The title field is required.'] },
        })
        const asForm = await call('/posts', {
            method: 'POST',
            headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'text/html', referer: 'http://app.test/posts/create' },
            body: 'title=',
            redirect: 'manual',
        })
        // 303 after a POST, as redirect() does, so the browser comes back with GET
        assert.equal(asForm.status, 303)
        assert.equal(asForm.headers.get('location'), '/posts/create')
    })

    test('authorization runs before the rules: a denied sender learns nothing about the fields', async () => {
        const Private = input({ title: v.string().required() }).authorize(() => false)
        const Hidden = input({ title: v.string().required() }).authorize(() => ({ allowed: false, status: 404 }))
        const Members = input({ title: v.string().required() }).authorize(authenticated)
        const call = server((route) => {
            route.post('/private', async (request) => json(await request.validate(Private)))
            route.post('/hidden', async (request) => json(await request.validate(Hidden)))
            route.post('/members', async (request) => json(await request.validate(Members)))
        })
        const headers = { 'content-type': 'application/json', accept: 'application/json' }
        const denied = await call('/private', { method: 'POST', headers, body: '{}' })
        assert.equal(denied.status, 403)
        assert.deepEqual(await denied.json(), { message: 'This action is unauthorized.' })
        assert.equal((await call('/hidden', { method: 'POST', headers, body: '{}' })).status, 404)
        assert.equal((await call('/members', { method: 'POST', headers, body: '{"title":"x"}' })).status, 403)
    })

    test('authenticated lets a signed-in user through', async () => {
        const decision = await openScope(
            { environment: 'testing', clock: systemClock, timeZone: 'UTC', resolve: () => assert.fail(), report: () => {} },
            'request',
            { slots: [userSlot.entry({ current: { id: 1 } })] },
        ).run(() => authenticated({} as HttpRequest, {}))
        assert.equal(decision, true)
    })
})

test('a field that is not a rule is refused where the input is written', () => {
    assert.throws(() => input({ title: 'string' } as never), {
        code: 'E_INVALID_INPUT',
        message: 'The field `title` of the input is not a rule. Use the v builders: v.string(), v.number(), …',
    })
})
