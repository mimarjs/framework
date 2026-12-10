// What providers contribute to validation through app.validation(): rules by name, messages in other languages and
// the password defaults, which a sign-in form's v.password().min(1) is not held to.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { Application, defineProvider, type Provider, StartupError } from 'mimarjs'
import { Password } from 'mimarjs/hash'
import { type HttpRequest, json } from 'mimarjs/http'
import { createTestApp, type TestApplication } from 'mimarjs/testing'
import { type AnyRule, anyone, input, type Messages, ValidationError, ValidationRegistry, v } from 'mimarjs/validation'

declare module 'mimarjs/validation' {
    interface CustomRules {
        vatNumber: string
        evenNumber: number
        notPassword: Password
    }
}

const basePath = join(import.meta.dirname, '..', 'fixtures', 'app')
const env = { LOG_CHANNEL: 'null' }

function boot(providers: Provider[], extra: Record<string, string> = {}): Promise<TestApplication> {
    return createTestApp(Application.configure({ basePath }).withProviders(providers).create(), { env: { ...env, ...extra } })
}

async function errorsOf(promise: Promise<unknown>): Promise<Record<string, readonly string[]>> {
    try {
        await promise
    } catch (error) {
        if (error instanceof ValidationError) return { ...error.errors }
        throw error
    }
    return {}
}

/** Validates `{ field: value }` with one rule in the application's scope: the value, or the field's first message. */
function check(app: TestApplication, rule: AnyRule, data: Record<string, unknown>) {
    return app.app.scope(async () => {
        try {
            return { ok: true as const, value: await input({ field: rule }).authorize(anyone).validate(data) }
        } catch (error) {
            if (!(error instanceof ValidationError)) throw error
            return { ok: false as const, message: error.errors.field?.[0] ?? '', errors: error.errors }
        }
    })
}

/** The problems a startup refused with. */
async function problemsOf(providers: Provider[]): Promise<string[]> {
    try {
        await boot(providers)
    } catch (error) {
        if (error instanceof StartupError) return error.problems.map((problem) => `${problem.code}: ${problem.message}`)
        throw error
    }
    return assert.fail('Expected startup to fail.')
}

const vat = defineProvider({
    name: 'vat',
    register(app) {
        app.validation()
            .rule('vatNumber', {
                message: 'The :attribute field must be a VAT number.',
                passes: (value) => /^[A-Z]{2}\d{8,12}$/.test(value),
            })
            .rule('evenNumber', { message: 'The :attribute field must be even.', passes: async (value) => value % 2 === 0 })
            .messages('fr', { vatNumber: 'Le champ :attribute doit être un numéro de TVA.' })
    },
})

const french: Messages = {
    required: 'Le champ :attribute est obligatoire.',
    unauthorized: "Cette action n'est pas autorisée.",
    summary: ':message (et :count autre erreur)',
    summaryPlural: ':message (et :count autres erreurs)',
}

describe('rules by name', () => {
    test("a provider's rule checks a present value and fails with its message", async () => {
        const app = await boot([vat])
        assert.deepEqual(await check(app, v.string().required().rule('vatNumber'), { field: 'GB123456789' }), {
            ok: true,
            value: { field: 'GB123456789' },
        })
        assert.equal((await check(app, v.string().rule('vatNumber'), { field: 'GB12' })).message, 'The field field must be a VAT number.')
        assert.equal((await check(app, v.number().rule('evenNumber'), { field: 3 })).message, 'The field field must be even.')
        // Blank and missing values are the presence rules' business, as with every rule.
        assert.deepEqual(await check(app, v.string().rule('vatNumber'), { field: '  ' }), { ok: true, value: { field: null } })
        assert.equal((await check(app, v.string().required().rule('vatNumber'), {})).message, 'The field field is required.')
    })

    test("its message changes for one field, for one input, and in the application's language", async () => {
        const app = await boot([vat])
        const field = await check(app, v.string().rule('vatNumber').message({ vatNumber: 'Check the VAT number.' }), { field: 'x' })
        assert.equal(field.ok === false && field.message, 'Check the VAT number.')
        const Order = input({ vat: v.string().rule('vatNumber').label('VAT number') })
            .messages({ 'vat.vatNumber': 'Ask your accountant for the :attribute.' })
            .authorize(anyone)
        assert.deepEqual(await app.app.scope(() => errorsOf(Order.validate({ vat: 'x' }))), {
            vat: ['Ask your accountant for the VAT number.'],
        })

        const fr = await boot([vat], { APP_LOCALE: 'fr' })
        assert.equal((await check(fr, v.string().rule('vatNumber'), { field: 'x' })).message, 'Le champ field doit être un numéro de TVA.')
        // As a Standard Schema, inside the application, too.
        const result = await fr.app.scope(async () => v.string().rule('vatNumber')['~standard'].validate('x'))
        assert.deepEqual(result, { issues: [{ message: 'Le champ value doit être un numéro de TVA.', path: [] }] })
    })

    test("the application's provider replaces a package's rule of the same name", async () => {
        const own = defineProvider({
            name: 'app',
            register(app) {
                app.validation().rule('vatNumber', {
                    message: 'The :attribute field must be a Dutch VAT number.',
                    passes: (value) => value.startsWith('NL'),
                })
            },
        })
        const app = await boot([vat, own])
        assert.equal((await check(app, v.string().rule('vatNumber'), { field: 'NL1' })).ok, true)
        assert.equal(
            (await check(app, v.string().rule('vatNumber'), { field: 'GB123456789' })).message,
            'The field field must be a Dutch VAT number.',
        )
    })

    test('a rule no provider registered says so, inside an application and outside one', async () => {
        const app = await boot([])
        await assert.rejects(check(app, v.number().rule('evenNumber'), { field: 2 }), {
            code: 'E_UNKNOWN_RULE',
            message:
                ".rule('evenNumber'): no provider registered a rule of that name. The provider that adds it calls app.validation().rule('evenNumber', …); list it in .withProviders([...]). No rules are registered.",
        })
        const some = await boot([vat])
        await assert.rejects(check(some, v.string().rule('notPassword' as never), { field: 'x' }), {
            message: /no provider registered a rule of that name\. .* Registered rules: evenNumber, vatNumber\.$/,
        })
        await assert.rejects(
            input({ field: v.number().rule('evenNumber') })
                .authorize(anyone)
                .validate({ field: 2 }),
            {
                code: 'E_UNKNOWN_RULE',
                message:
                    ".rule('evenNumber') ran outside an application, where no provider registered rules. Validate inside a request, a command, a job or a test application's scope.",
            },
        )
        assert.throws(() => v.string().rule('' as never), {
            code: 'E_INVALID_RULE',
            message: ".rule() takes the name a provider registered the rule under: v.string().rule('vatNumber').",
        })
    })

    test('a rule that cannot work stops startup, naming its provider', async () => {
        const named = (name: string, rule: unknown) =>
            defineProvider({ name: `p-${name || 'blank'}`, register: (app) => void app.validation().rule(name as never, rule as never) })
        const good = { message: 'The :attribute field is wrong.', passes: () => true }
        assert.deepEqual(await problemsOf([named('required', good), named('billing.vat', good), named('', good)]), [
            'E_PROVIDER_FAILED: The "p-required" provider failed in register(): app.validation().rule() needs a name of letters and digits that no built-in rule has, not "required": app.validation().rule(\'vatNumber\', { message, passes }).',
            'E_PROVIDER_FAILED: The "p-billing.vat" provider failed in register(): app.validation().rule() needs a name of letters and digits that no built-in rule has, not "billing.vat": app.validation().rule(\'vatNumber\', { message, passes }).',
            'E_PROVIDER_FAILED: The "p-blank" provider failed in register(): app.validation().rule() needs a name of letters and digits that no built-in rule has, not "": app.validation().rule(\'vatNumber\', { message, passes }).',
        ])
        assert.deepEqual(await problemsOf([named('noMessage', { passes: () => true }), named('noCheck', { message: 'Wrong.' })]), [
            "E_PROVIDER_FAILED: The \"p-noMessage\" provider failed in register(): app.validation().rule('noMessage') needs a message and a check: { message: 'The :attribute field must be …', passes: (value) => … }.",
            "E_PROVIDER_FAILED: The \"p-noCheck\" provider failed in register(): app.validation().rule('noCheck') needs a message and a check: { message: 'The :attribute field must be …', passes: (value) => … }.",
        ])
    })
})

describe('messages in other languages', () => {
    const translations = defineProvider({ name: 'french', register: (app) => void app.validation().messages('fr', french) })

    test('APP_LOCALE chooses them: messages, the summary and the refusal; what is missing stays English', async () => {
        const app = await boot([translations], { APP_LOCALE: 'fr' })
        const Post = input({ title: v.string().required(), body: v.string().required().max(3) }).authorize(anyone)
        const error = await app.app.scope(() =>
            Post.validate({ body: 'too long' }).then(
                () => null,
                (failure: unknown) => failure,
            ),
        )
        assert.ok(error instanceof ValidationError)
        assert.deepEqual(error.errors, {
            title: ['Le champ title est obligatoire.'],
            body: ['The body field must not be greater than 3 characters.'],
        })
        assert.equal(error.message, 'Le champ title est obligatoire. (et 1 autre erreur)')

        const english = await boot([translations])
        assert.deepEqual(await english.app.scope(() => errorsOf(Post.validate({}))), {
            title: ['The title field is required.'],
            body: ['The body field is required.'],
        })
    })

    test('a refused sender and a failed request are answered in the language', async () => {
        const Comment = input({ text: v.string().required(), name: v.string().required() }).authorize(() => false)
        const Open = input({ text: v.string().required(), name: v.string().required() }).authorize(anyone)
        const routes = defineProvider({
            name: 'routes',
            register(app) {
                app.routing().routes((route) => {
                    route.post('/closed', async (request: HttpRequest) => json(await request.validate(Comment)))
                    route.post('/open', async (request: HttpRequest) => json(await request.validate(Open)))
                })
            },
        })
        const app = await boot([translations, routes], { APP_LOCALE: 'fr' })
        const refused = await app.post('/closed', { json: {} })
        refused.assertForbidden()
        assert.equal((refused.json() as { message: string }).message, "Cette action n'est pas autorisée.")
        const failed = await app.post('/open', { json: {} })
        failed.assertUnprocessable()
        assert.deepEqual(failed.json(), {
            message: 'Le champ text est obligatoire. (et 1 autre erreur)',
            errors: { text: ['Le champ text est obligatoire.'], name: ['Le champ name est obligatoire.'] },
        })
    })

    test("a regional locale falls back to its language's messages; messages for en change the English wording", async () => {
        const regional = defineProvider({
            name: 'regional',
            register: (app) =>
                void app
                    .validation()
                    .messages('fr', french)
                    .messages('fr-CA', { 'max.string': 'Le champ :attribute ne doit pas dépasser :max caractères.' }),
        })
        const canada = await boot([regional], { APP_LOCALE: 'fr-CA' })
        assert.deepEqual(
            await canada.app.scope(() =>
                errorsOf(
                    input({ a: v.string().required(), b: v.string().max(2) })
                        .authorize(anyone)
                        .validate({ b: 'abc' }),
                ),
            ),
            {
                a: ['Le champ a est obligatoire.'],
                b: ['Le champ b ne doit pas dépasser 2 caractères.'],
            },
        )

        const wording = defineProvider({
            name: 'wording',
            register: (app) => void app.validation().messages('en', { required: 'Please fill in the :attribute.' }),
        })
        const app = await boot([wording])
        assert.equal((await check(app, v.string().required(), {})).message, 'Please fill in the field.')
    })

    test("a later provider's messages replace an earlier one's, one by one", async () => {
        const first = defineProvider({
            name: 'first',
            register: (app) => void app.validation().messages('fr', { required: 'Premier.', email: 'Adresse invalide.' }),
        })
        const second = defineProvider({ name: 'second', register: (app) => void app.validation().messages('fr', { required: 'Second.' }) })
        const app = await boot([first, second], { APP_LOCALE: 'fr' })
        assert.deepEqual(
            await app.app.scope(() =>
                errorsOf(input({ a: v.string().required(), b: v.string().email() }).authorize(anyone).validate({ b: 'x' })),
            ),
            { a: ['Second.'], b: ['Adresse invalide.'] },
        )
    })

    test('messages that are not texts by rule name stop startup; registering after validation began is refused', async () => {
        const broken = defineProvider({ name: 'broken', register: (app) => void app.validation().messages('fr', { required: 3 } as never) })
        assert.deepEqual(await problemsOf([broken]), [
            "E_PROVIDER_FAILED: The \"broken\" provider failed in register(): app.validation().messages() takes a locale and texts by rule name: app.validation().messages('fr', { required: 'Le champ :attribute est obligatoire.' }).",
        ])
        const registry = new ValidationRegistry('en')
        registry.catalogue()
        assert.throws(() => registry.messages('fr', french), {
            code: 'E_VALIDATION_REGISTERED',
            message: "app.validation().messages() was called after validation began. Call it in a service provider's register().",
        })
    })
})

describe('password defaults', () => {
    const strong = defineProvider({
        name: 'security',
        register: (app) => void app.validation().passwords(() => v.password().min(12).mixedCase()),
    })
    const register = v.password().required().confirmed()
    const signIn = v.password().required().min(1)

    test('v.password() checks the defaults a provider set, with its own checks', async () => {
        const app = await boot([strong])
        assert.deepEqual((await check(app, register, { field: 'Short1', fieldConfirmation: 'Short1' })).errors, {
            field: ['The field field must be at least 12 characters.'],
        })
        assert.equal(
            (await check(app, register, { field: 'all lowercase words', fieldConfirmation: 'all lowercase words' })).message,
            'The field field must contain at least one uppercase and one lowercase letter.',
        )
        // confirmed() is the rule's own check, so it still runs.
        assert.equal(
            (await check(app, register, { field: 'Long Enough Words', fieldConfirmation: 'other' })).message,
            'The field field confirmation does not match.',
        )
        const passed = await check(app, register, { field: 'Long Enough Words', fieldConfirmation: 'Long Enough Words' })
        assert.ok(passed.ok && passed.value.field instanceof Password)
    })

    test("a sign-in form's v.password().min(1) is not held to them, so a password set before they changed still signs in", async () => {
        const app = await boot([strong])
        assert.equal((await check(app, signIn, { field: 'old' })).ok, true)
        assert.equal(
            (await check(app, register, { field: 'old', fieldConfirmation: 'old' })).message,
            'The field field must be at least 12 characters.',
        )
        // Any strength of its own replaces the defaults: letters() keeps the built-in 8 characters and adds letters.
        assert.equal((await check(app, v.password().letters(), { field: 'eightchr' })).ok, true)
        assert.equal(
            (await check(app, v.password().letters(), { field: '12345678' })).message,
            'The field field must contain at least one letter.',
        )
    })

    test("without defaults v.password() takes 8 characters; the last provider's defaults win, and may depend on the environment", async () => {
        const plain = await boot([])
        assert.equal((await check(plain, v.password(), { field: 'seven77' })).message, 'The field field must be at least 8 characters.')
        assert.equal((await check(plain, v.password(), { field: 'eight888' })).ok, true)

        const own = defineProvider({ name: 'app', register: (app) => void app.validation().passwords(() => v.password().min(14)) })
        const app = await boot([strong, own])
        assert.equal(
            (await check(app, v.password(), { field: 'Thirteen char' })).message,
            'The field field must be at least 14 characters.',
        )
        assert.equal((await check(app, v.password(), { field: 'fourteen chars' })).ok, true)

        const production = defineProvider({
            name: 'production',
            register: (app) =>
                void app.validation().passwords(() => (app.config.app.environment === 'production' ? v.password().min(12) : v.password())),
        })
        assert.equal((await check(await boot([production]), v.password(), { field: 'eight888' })).ok, true)
    })

    test('defaults that are not a password rule stop startup, naming the provider', async () => {
        const wrong = defineProvider({
            name: 'wrong',
            register: (app) => void app.validation().passwords(() => v.string().min(12) as never),
        })
        const value = defineProvider({ name: 'value', register: (app) => void app.validation().passwords(v.password() as never) })
        assert.deepEqual(await problemsOf([wrong, value]), [
            'E_PROVIDER_FAILED: The "wrong" provider failed in register(): app.validation().passwords() takes a function that returns a password rule: app.validation().passwords(() => v.password().min(12).mixedCase()). It returned a string rule.',
            'E_PROVIDER_FAILED: The "value" provider failed in register(): app.validation().passwords() takes a function that returns a password rule: app.validation().passwords(() => v.password().min(12).mixedCase()). It was given a password rule.',
        ])
    })
})
