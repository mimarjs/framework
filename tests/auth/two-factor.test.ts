// Two-factor authentication: TOTP codes against RFC 6238's test vectors, the window either side of now, codes used
// once and never older than the last, the setup URL, secrets and recovery codes.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { twoFactor } from 'mimarjs/auth'
import { createTestApp, type TestApplication } from 'mimarjs/testing'
import { setup } from '../fixtures/app/bootstrap.ts'

let instance: TestApplication
const unit = <T>(work: () => T | Promise<T>) => instance.app.scope(async () => work())
const at = (seconds: number) => instance.clock.freeze(Temporal.Instant.fromEpochMilliseconds(seconds * 1000))

// RFC 6238's SHA-1 secret, the ASCII "12345678901234567890", in base32.
const rfcSecret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'

before(async () => {
    instance = await createTestApp(setup.create(), { env: { LOG_CHANNEL: 'null' } })
})
after(() => instance.app.close())

test('codes match RFC 6238 (SHA-1), as six digits', async () => {
    const vectors: [number, string][] = [
        [59, '287082'],
        [1111111109, '081804'],
        [1111111111, '050471'],
        [1234567890, '005924'],
        [2000000000, '279037'],
        [20000000000, '353130'],
    ]
    for (const [seconds, code] of vectors) {
        at(seconds)
        assert.equal(await unit(() => twoFactor.code(rfcSecret)), code, `at ${seconds}`)
    }
})

test('verify() accepts the current step and one either side, and nothing further', async () => {
    const secret = twoFactor.generateSecret()
    at(1_700_000_000)
    const now = await unit(() => twoFactor.code(secret))
    at(1_700_000_000 - 30)
    const previous = await unit(() => twoFactor.code(secret))
    at(1_700_000_000 - 60)
    const tooOld = await unit(() => twoFactor.code(secret))
    at(1_700_000_000 + 30)
    const next = await unit(() => twoFactor.code(secret))
    at(1_700_000_000 + 60)
    const tooNew = await unit(() => twoFactor.code(secret))
    at(1_700_000_000)
    assert.equal(await unit(() => twoFactor.verify(secret, tooOld)), false)
    assert.equal(await unit(() => twoFactor.verify(secret, tooNew)), false)
    assert.equal(await unit(() => twoFactor.verify(secret, previous)), true)
    assert.equal(await unit(() => twoFactor.verify(secret, now)), true)
    assert.equal(await unit(() => twoFactor.verify(secret, next)), true)
})

test('a code is accepted once, and none older than the last accepted', async () => {
    const secret = twoFactor.generateSecret()
    at(1_800_000_000)
    const now = await unit(() => twoFactor.code(secret))
    at(1_800_000_000 - 30)
    const previous = await unit(() => twoFactor.code(secret))
    at(1_800_000_000)
    assert.equal(await unit(() => twoFactor.verify(secret, now)), true)
    assert.equal(await unit(() => twoFactor.verify(secret, now)), false, 'the same code again')
    assert.equal(await unit(() => twoFactor.verify(secret, previous)), false, 'an older code after a newer one')
    const [first, second] = await unit(() => Promise.all([twoFactor.verify(secret, now), twoFactor.verify(secret, now)]))
    assert.deepEqual([first, second], [false, false])
    // Another secret's codes are its own.
    const other = twoFactor.generateSecret()
    assert.equal(await unit(() => twoFactor.verify(other, twoFactor.code(other))), true)
    // Two requests at once with a fresh code: one wins.
    at(1_800_000_000 + 30)
    const fresh = await unit(() => twoFactor.code(secret))
    const both = await unit(() => Promise.all([twoFactor.verify(secret, fresh), twoFactor.verify(secret, fresh)]))
    assert.deepEqual(both.sort(), [false, true])
})

test('verify() ignores spaces and refuses anything but six digits', async () => {
    const secret = twoFactor.generateSecret()
    at(1_900_000_000)
    const code = await unit(() => twoFactor.code(secret))
    for (const wrong of ['', '12345', '1234567', 'abcdef', `${code.slice(0, 5)}x`, '١٢٣٤٥٦']) {
        assert.equal(await unit(() => twoFactor.verify(secret, wrong)), false, JSON.stringify(wrong))
    }
    assert.equal(await unit(() => twoFactor.verify(secret, 42 as never)), false)
    assert.equal(await unit(() => twoFactor.verify(secret, ` ${code.slice(0, 3)} ${code.slice(3)} `)), true)
})

test('a secret is 160 random bits in base32, and a malformed one says what it should be', async () => {
    const secrets = new Set(Array.from({ length: 20 }, () => twoFactor.generateSecret()))
    assert.equal(secrets.size, 20)
    for (const secret of secrets) assert.match(secret, /^[A-Z2-7]{32}$/)
    // As people type it: lower case, spaces, hyphens.
    at(59)
    assert.equal(await unit(() => twoFactor.code('gezd gnbv-gy3t qojq gezd gnbv gy3t qojq')), '287082')
    assert.throws(() => twoFactor.url({ issuer: 'Acme', account: 'ada@example.com', secret: 'not base32!' }), {
        code: 'E_INVALID_TWO_FACTOR_SECRET',
        message: 'twoFactor.url() takes a base32 secret, as twoFactor.generateSecret() makes.',
    })
    await assert.rejects(
        unit(() => twoFactor.verify('0189', '123456')),
        { code: 'E_INVALID_TWO_FACTOR_SECRET' },
    )
})

test('url() is the otpauth URL authenticator apps read', () => {
    assert.equal(
        twoFactor.url({ issuer: 'Acme & Co', account: 'ada+mfa@example.com', secret: rfcSecret }),
        `otpauth://totp/Acme%20%26%20Co:ada%2Bmfa%40example.com?secret=${rfcSecret}&issuer=Acme%20%26%20Co&algorithm=SHA1&digits=6&period=30`,
    )
})

test('qrCode() draws the URL as an SVG', () => {
    const svg = twoFactor.qrCode(twoFactor.url({ issuer: 'Acme', account: 'ada@example.com', secret: rfcSecret }))
    assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 (\d+) \1"/)
    assert.match(svg, /<path d="(M\d+,\d+h1v1h-1z)+" fill="#000000"\/><\/svg>$/)
})

test('recovery codes are eight distinct xxxxxxxxxx-xxxxxxxxxx codes', () => {
    const codes = twoFactor.recoveryCodes()
    assert.equal(codes.length, 8)
    assert.equal(new Set(codes).size, 8)
    for (const code of codes) assert.match(code, /^[A-Za-z0-9]{10}-[A-Za-z0-9]{10}$/)
    assert.equal(twoFactor.recoveryCodes(3).length, 3)
})

test('a recovery code is used once: the codes left come back, or null for a code that is none of them', () => {
    const codes = ['aaaaaaaaaa-bbbbbbbbbb', 'cccccccccc-dddddddddd', 'aaaaaaaaaa-bbbbbbbbbb']
    assert.deepEqual(twoFactor.redeemRecoveryCode(codes, ' cccccccccc-dddddddddd '), ['aaaaaaaaaa-bbbbbbbbbb', 'aaaaaaaaaa-bbbbbbbbbb'])
    assert.deepEqual(twoFactor.redeemRecoveryCode(codes, 'aaaaaaaaaa-bbbbbbbbbb'), ['cccccccccc-dddddddddd', 'aaaaaaaaaa-bbbbbbbbbb'])
    assert.deepEqual(codes, ['aaaaaaaaaa-bbbbbbbbbb', 'cccccccccc-dddddddddd', 'aaaaaaaaaa-bbbbbbbbbb'], 'the list given is not changed')
    assert.equal(twoFactor.redeemRecoveryCode(codes, 'cccccccccc-ddddddddde'), null)
    assert.equal(twoFactor.redeemRecoveryCode(codes, ''), null)
    assert.equal(twoFactor.redeemRecoveryCode([], 'aaaaaaaaaa-bbbbbbbbbb'), null)
})

test('the code and verify helpers need an application', async () => {
    assert.throws(() => twoFactor.code(rfcSecret), /twoFactor\.code\(\)/)
})
