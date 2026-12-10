// The files `install:api` writes: bearer tokens for the application's users, the routes that issue, use and revoke
// them, and their tests. An application whose users have the starter kits' two-factor columns gets the handler and the
// tests that ask those users for a code as well as the password.

export const apiTokenModelStub = `import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { belongsTo, column, Model } from 'mimarjs/model'
import { User } from 'app/models/user'

function digest(text: string): string {
    return createHash('sha256').update(text).digest('hex')
}

/**
 * A bearer token, as \`prefix.secret\`. Only the SHA-256 of the whole token is stored: the prefix finds the row without
 * searching by the secret, and the hashes are compared in constant time.
 */
export class ApiToken extends Model('api_tokens', {
    id: column.id(),
    userId: column.foreignId(),
    name: column.string(),
    prefix: column.string(),
    hash: column.string().hidden(),
    lastUsedAt: column.timestamp().nullable(),
    ...column.timestamps(),
}) {
    override relations() {
        return { user: belongsTo(() => User, { foreignKey: 'userId' }) }
    }

    /** A new token for \`user\`: the row, and the token itself, which is shown once and never stored. */
    static async issue(user: User, name: string): Promise<{ token: ApiToken; plain: string }> {
        const prefix = randomBytes(6).toString('hex')
        const plain = \`\${prefix}.\${randomBytes(32).toString('base64url')}\`
        const token = await ApiToken.create({ userId: user.id, name, prefix, hash: digest(plain) })
        return { token, plain }
    }

    /** The token, with its user, or null for an unknown or altered one. */
    static async findByPlainToken(plain: string) {
        const prefix = plain.split('.')[0] ?? ''
        if (!/^[0-9a-f]{12}$/.test(prefix)) return null
        const token = await ApiToken.query().with('user').where('prefix', prefix).first()
        if (token === null) return null
        return timingSafeEqual(Buffer.from(token.hash), Buffer.from(digest(plain))) ? token : null
    }
}
`

export const apiTokensMigrationStub = `import { defineMigration, schema } from 'mimarjs/schema'

export default defineMigration(async () => {
    // Bearer tokens: the first characters find the row, the hash of the whole token checks it.
    await schema.create('api_tokens', (table) => {
        table.id()
        table.foreignId('user_id').constrained().cascadeOnDelete()
        table.string('name', 80)
        table.string('prefix', 12).unique()
        table.string('hash', 64)
        table.timestamp('last_used_at').nullable()
        table.timestamps()
    })
})
`

export const apiTokenMiddlewareStub = `import { now } from 'mimarjs'
import { authVia } from 'mimarjs/auth'
import { ApiToken } from 'app/models/api-token'

/**
 * Signs in the user whose token the request carries (\`Authorization: Bearer …\`), for that request alone, and records
 * when the token was used. Put authenticate() after it to turn away requests without a valid token.
 */
export const apiToken = authVia(async function apiToken(request) {
    const plain = request.bearerToken()
    const token = plain === null ? null : await ApiToken.findByPlainToken(plain)
    if (token === null) return null
    await token.update({ lastUsedAt: now() })
    return token.user
})
`

export const tokensHandlerStub = `import { auth } from 'mimarjs/auth'
import { created, type HttpRequest, noContent, rateLimit } from 'mimarjs/http'
import { anyone, input, v, ValidationError } from 'mimarjs/validation'
import { ApiToken } from 'app/models/api-token'

const IssueToken = input({
    email: v.string().required().email().max(255).lowercase(),
    // Any length: signing in checks a password, it does not judge it.
    password: v.password().required().min(1),
    // What the token is for, such as "Ada's phone": a list of the user's tokens shows it.
    deviceName: v.string().required().max(80),
}).authorize(anyone)

/**
 * Signs in with an address and a password, and answers with a new token. Five wrong tries a minute for one address
 * from one IP, then a wait; a right one clears the count.
 */
export async function store(request: HttpRequest) {
    const form = await request.validate(IssueToken)
    const key = \`api-tokens:\${form.email}|\${request.ip}\`
    const attempt = await rateLimit.hit(key, { perMinute: 5 })
    if (!attempt.allowed) {
        throw ValidationError.withMessages({ email: \`Too many attempts. Try again in \${attempt.retryAfter} seconds.\` })
    }
    // An unknown address, a wrong password and an account without a usable one take the same time and get one answer.
    const user = await auth.validate({ email: form.email, password: form.password })
    if (user === null) {
        throw ValidationError.withMessages({ email: 'These credentials do not match our records.' })
    }
    await rateLimit.clear(key)
    const { plain } = await ApiToken.issue(user, form.deviceName)
    return created({ data: { token: plain } })
}

/** Revokes the token the request was made with: signing out, for that device. */
export async function destroy(request: HttpRequest) {
    const token = await ApiToken.findByPlainToken(request.bearerToken() ?? '')
    await token?.delete()
    return noContent()
}
`

/** The tokens handler for users with two-factor authentication: the password is not enough without a code. */
export const twoFactorTokensHandlerStub = `import { auth, twoFactor } from 'mimarjs/auth'
import { created, type HttpRequest, noContent, rateLimit } from 'mimarjs/http'
import { anyone, input, v, ValidationError } from 'mimarjs/validation'
import { ApiToken } from 'app/models/api-token'

const IssueToken = input({
    email: v.string().required().email().max(255).lowercase(),
    // Any length: signing in checks a password, it does not judge it.
    password: v.password().required().min(1),
    // What the token is for, such as "Ada's phone": a list of the user's tokens shows it.
    deviceName: v.string().required().max(80),
    // With two-factor authentication on: a code from the authenticator app, or one of the recovery codes.
    code: v.string().max(16),
    recoveryCode: v.string().max(64),
}).authorize(anyone)

/**
 * Signs in with an address and a password, and answers with a new token. A user with two-factor authentication on
 * also sends a code from their authenticator app, or a recovery code, which is used up. Five wrong tries a minute for
 * one address from one IP, and five wrong codes a minute for one user, then a wait; a right one clears the count.
 */
export async function store(request: HttpRequest) {
    const form = await request.validate(IssueToken)
    const key = \`api-tokens:\${form.email}|\${request.ip}\`
    const attempt = await rateLimit.hit(key, { perMinute: 5 })
    if (!attempt.allowed) {
        throw ValidationError.withMessages({ email: \`Too many attempts. Try again in \${attempt.retryAfter} seconds.\` })
    }
    // An unknown address, a wrong password and an account without a usable one take the same time and get one answer.
    const user = await auth.validate({ email: form.email, password: form.password })
    if (user === null) {
        throw ValidationError.withMessages({ email: 'These credentials do not match our records.' })
    }
    if (user.twoFactorConfirmedAt !== null) {
        if (!form.code && !form.recoveryCode) {
            throw ValidationError.withMessages({
                code: 'Two-factor authentication is on for this account: send a code from the authenticator app, or a recovery code.',
            })
        }
        // Counted for the user, from any address, under the same key as the sign-in page's challenge: more addresses
        // give no more guesses.
        const field = form.recoveryCode ? 'recoveryCode' : 'code'
        const codeKey = \`two-factor:\${user.id}\`
        const codeAttempt = await rateLimit.hit(codeKey, { perMinute: 5 })
        if (!codeAttempt.allowed) {
            throw ValidationError.withMessages({ [field]: \`Too many attempts. Try again in \${codeAttempt.retryAfter} seconds.\` })
        }
        if (form.recoveryCode) {
            const left = twoFactor.redeemRecoveryCode(user.twoFactorRecoveryCodes ?? [], form.recoveryCode)
            if (left === null) throw ValidationError.withMessages({ recoveryCode: 'The recovery code is invalid.' })
            await user.update({ twoFactorRecoveryCodes: left })
        } else if (user.twoFactorSecret === null || !(await twoFactor.verify(user.twoFactorSecret, form.code ?? ''))) {
            throw ValidationError.withMessages({ code: 'The code is invalid.' })
        }
        await rateLimit.clear(codeKey)
    }
    await rateLimit.clear(key)
    const { plain } = await ApiToken.issue(user, form.deviceName)
    return created({ data: { token: plain } })
}

/** Revokes the token the request was made with: signing out, for that device. */
export async function destroy(request: HttpRequest) {
    const token = await ApiToken.findByPlainToken(request.bearerToken() ?? '')
    await token?.delete()
    return noContent()
}
`

export const userHandlerStub = `import { auth } from 'mimarjs/auth'
import { type HttpRequest, json } from 'mimarjs/http'

/** The user the token belongs to. */
export function show(_request: HttpRequest) {
    return json({ data: auth.userOrFail() })
}
`

export const apiRoutesStub = `import { authenticate } from 'mimarjs/auth'
import type { Router } from 'mimarjs/routing'
import * as tokens from 'app/http/handlers/api/tokens'
import * as user from 'app/http/handlers/api/user'
import { apiToken } from 'app/http/middleware/api-token'

/** Mounted under /api, without sessions or cookies. A request signs in with its token: Authorization: Bearer … */
export default (route: Router) => {
    route.post('/tokens', tokens.store)

    route.group({ middleware: [apiToken, authenticate()] }, (route) => {
        route.get('/user', user.show)
        route.delete('/tokens/current', tokens.destroy)
    })
}
`

const tokensTests = `const signIn = { email: 'ada@example.com', password: 'password', deviceName: 'laptop' }

test('the right password gets a token; only its hash is kept, and its use is recorded', async (app) => {
    const now = app.freezeTime(Temporal.Instant.from('2026-06-01T12:00:00Z'))
    const ada = await app.create(users, { email: 'ada@example.com', password: new Password('password') })
    const response = await app.post('/api/tokens', { json: { ...signIn, email: 'ADA@example.com' } })
    response.assertCreated()
    const plain = response.json<{ data: { token: string } }>().data.token
    assert.match(plain, /^[0-9a-f]{12}\\.[\\w-]{43}$/)
    const token = await ApiToken.query().where('userId', ada.id).firstOrFail()
    assert.equal(token.prefix, plain.split('.')[0])
    assert.notEqual(token.hash, plain)
    assert.equal(token.lastUsedAt, null)

    app.travel('1 hour')
    ;(await app.withToken(plain).get('/api/user')).assertOk().assertJson({ data: { id: ada.id, email: 'ada@example.com' } })
    assert.equal((await ApiToken.findOrFail(token.id)).lastUsedAt?.epochMilliseconds, now.add({ hours: 1 }).epochMilliseconds)
})

test('a wrong password, an unknown address and an account without a usable password get the same answer', async (app) => {
    await app.create(users, { email: 'ada@example.com', password: new Password('password') })
    // A bcrypt hash, as an account imported from another application keeps until its owner sets a new password.
    const imported = '$2y$12$R9h/cIPz0gi.URNNX3kh2OPST9/PgBkqquzi.Ss7KIUgO2t0jWMUW' as PasswordHash
    await app.create(users, { email: 'grace@example.com', password: imported })
    const message = { email: 'These credentials do not match our records.' }
    ;(await app.post('/api/tokens', { json: { ...signIn, password: 'wrong-password' } })).assertUnprocessable().assertInvalid(message)
    ;(await app.post('/api/tokens', { json: { ...signIn, email: 'nobody@example.com' } })).assertUnprocessable().assertInvalid(message)
    ;(await app.post('/api/tokens', { json: { ...signIn, email: 'grace@example.com' } })).assertUnprocessable().assertInvalid(message)
    ;(await app.post('/api/tokens', { json: { email: 'ada@example.com' } })).assertInvalid(['password', 'deviceName'])
    await app.assertDatabaseEmpty(ApiToken)
})

test('after five wrong tries for an address, one more every 12 seconds, even with the right password', async (app) => {
    app.freezeTime(Temporal.Instant.from('2026-06-01T12:00:00Z'))
    await app.create(users, { email: 'ada@example.com', password: new Password('password') })
    const attempt = (password: string) => app.post('/api/tokens', { json: { ...signIn, password } })
    for (let i = 0; i < 5; i++) (await attempt('wrong-password')).assertInvalid({ email: 'do not match' })
    ;(await attempt('password')).assertInvalid({ email: 'Too many attempts. Try again in 12 seconds.' })
    app.travel('12 seconds')
    ;(await attempt('password')).assertCreated()
})

test('revoking the current token signs that device out, and no other', async (app) => {
    const ada = await app.create(users)
    const { plain: laptop } = await ApiToken.issue(ada, 'laptop')
    const { plain: phone } = await ApiToken.issue(ada, 'phone')
    ;(await app.withToken(laptop).delete('/api/tokens/current')).assertNoContent()
    ;(await app.withToken(laptop).get('/api/user')).assertUnauthorized()
    ;(await app.withToken(phone).get('/api/user')).assertOk()
    await app.assertDatabaseCount(ApiToken, 1)
})
`

export const tokensTestStub = `import assert from 'node:assert/strict'
import { Password, type PasswordHash } from 'mimarjs/hash'
import { users } from 'app/database/factories/user'
import { ApiToken } from 'app/models/api-token'
import { test } from 'app/tests/setup'

${tokensTests}`

/** The tests of the two-factor tokens handler: the ones above, and the code. */
export const twoFactorTokensTestStub = `import assert from 'node:assert/strict'
import { now } from 'mimarjs'
import { twoFactor } from 'mimarjs/auth'
import { Password, type PasswordHash } from 'mimarjs/hash'
import { users } from 'app/database/factories/user'
import { ApiToken } from 'app/models/api-token'
import { User } from 'app/models/user'
import { test } from 'app/tests/setup'

${tokensTests}
/** Ada, with two-factor authentication on, as the settings page leaves it. */
const ada = () => ({
    email: 'ada@example.com',
    password: new Password('password'),
    twoFactorSecret: twoFactor.generateSecret(),
    twoFactorRecoveryCodes: twoFactor.recoveryCodes(),
    twoFactorConfirmedAt: now(),
})

test('with two-factor authentication on, the password alone gets no token; a code from the app does, once', async (app) => {
    const user = await app.create(users, ada())
    const code = twoFactor.code(user.twoFactorSecret!)
    ;(await app.post('/api/tokens', { json: signIn })).assertUnprocessable().assertInvalid({
        code: 'Two-factor authentication is on for this account: send a code from the authenticator app, or a recovery code.',
    })
    ;(await app.post('/api/tokens', { json: { ...signIn, code: '000000' } })).assertInvalid({ code: 'The code is invalid.' })
    // A wrong password is turned away before the code is looked at, so the code is not used up.
    ;(await app.post('/api/tokens', { json: { ...signIn, password: 'wrong-password', code } })).assertInvalid({ email: 'do not match' })
    await app.assertDatabaseEmpty(ApiToken)
    ;(await app.post('/api/tokens', { json: { ...signIn, code } })).assertCreated()
    ;(await app.post('/api/tokens', { json: { ...signIn, code } })).assertInvalid({ code: 'The code is invalid.' })
    await app.assertDatabaseCount(ApiToken, 1)
})

test('a recovery code in place of the code gets a token, and is used up', async (app) => {
    const user = await app.create(users, ada())
    const [first, ...rest] = user.twoFactorRecoveryCodes!
    const message = { recoveryCode: 'The recovery code is invalid.' }
    ;(await app.post('/api/tokens', { json: { ...signIn, recoveryCode: 'wrong-code' } })).assertInvalid(message)
    ;(await app.post('/api/tokens', { json: { ...signIn, recoveryCode: first! } })).assertCreated()
    assert.deepEqual((await User.findOrFail(user.id)).twoFactorRecoveryCodes, rest)
    ;(await app.post('/api/tokens', { json: { ...signIn, recoveryCode: first! } })).assertInvalid(message)
    await app.assertDatabaseCount(ApiToken, 1)
})

test('five wrong codes a minute for the user, from any address, then a wait even for the right one', async (app) => {
    app.freezeTime(Temporal.Instant.from('2026-06-01T12:00:00Z'))
    const user = await app.create(users, ada())
    const attempt = (ip: string, given: string) => app.withIp(ip).post('/api/tokens', { json: { ...signIn, code: given } })
    for (let i = 1; i <= 5; i++) (await attempt(\`203.0.113.\${i}\`, '000000')).assertInvalid({ code: 'The code is invalid.' })
    const code = twoFactor.code(user.twoFactorSecret!)
    ;(await attempt('203.0.113.6', code)).assertInvalid({ code: 'Too many attempts. Try again in 12 seconds.' })
    app.travel('12 seconds')
    ;(await attempt('203.0.113.6', code)).assertCreated()
})
`

export const userTestStub = `import assert from 'node:assert/strict'
import { users } from 'app/database/factories/user'
import { ApiToken } from 'app/models/api-token'
import { test } from 'app/tests/setup'

test('the user is the token’s owner, without the hidden columns', async (app) => {
    const ada = await app.create(users, { name: 'Ada' })
    const { plain } = await ApiToken.issue(ada, 'laptop')
    const response = await app.withToken(plain).get('/api/user')
    response.assertOk().assertJson({ data: { id: ada.id, name: 'Ada', email: ada.email } })
    const data = response.json<{ data: Record<string, unknown> }>().data
    assert.equal(data.password, undefined)
})

test('no token, an unknown one, or an altered one is a 401', async (app) => {
    const ada = await app.create(users)
    const { plain } = await ApiToken.issue(ada, 'laptop')
    ;(await app.get('/api/user')).assertUnauthorized().assertJson({ message: 'Unauthenticated.' })
    ;(await app.withToken('0123456789ab.not-a-token').get('/api/user')).assertUnauthorized()
    const altered = \`\${plain.slice(0, -1)}\${plain.endsWith('A') ? 'B' : 'A'}\`
    ;(await app.withToken(altered).get('/api/user')).assertUnauthorized()
})
`
