import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { test } from 'node:test'
import { DecryptError, Encrypter, generateKey, parseKey } from '../../src/crypt/crypt.ts'

const key = randomBytes(32)

test('a generated key is base64: and 32 bytes', () => {
    const generated = generateKey()
    assert.match(generated, /^base64:/)
    assert.equal(parseKey(generated).length, 32)
    assert.throws(() => parseKey('not-a-key'), {
        code: 'E_INVALID_APP_KEY',
        message: 'APP_KEY must be "base64:" followed by 32 random bytes in base64. Generate one with: npx mimar key:generate',
    })
    assert.throws(() => parseKey(`base64:${randomBytes(16).toString('base64')}`), { code: 'E_INVALID_APP_KEY' })
})

test('values round-trip, and every encryption uses a new nonce', () => {
    const encrypter = new Encrypter(key)
    const value = { user: 1, roles: ['admin'], note: 'héllo' }
    const first = encrypter.encrypt(value)
    assert.deepEqual(encrypter.decrypt(first), value)
    assert.notEqual(encrypter.encrypt(value), first)
    assert.equal(encrypter.decryptString(encrypter.encryptString('plain text')), 'plain text')
})

test('the payload names the key and nothing readable', () => {
    const encrypter = new Encrypter(key)
    const payload = JSON.parse(Buffer.from(encrypter.encryptString('secret'), 'base64url').toString())
    assert.deepEqual(Object.keys(payload), ['v', 'k', 'n', 'c', 't'])
    assert.equal(payload.v, 1)
    assert.equal(payload.k, encrypter.keyId)
    assert.match(encrypter.keyId, /^[0-9a-f]{8}$/)
})

test('tampering with any field fails', () => {
    const encrypter = new Encrypter(key)
    const payload = JSON.parse(Buffer.from(encrypter.encryptString('secret value'), 'base64url').toString())
    const flip = (text: string) => {
        const bytes = Buffer.from(text, 'base64url')
        bytes[0] = bytes[0]! ^ 1
        return bytes.toString('base64url')
    }
    for (const field of ['n', 'c', 't'] as const) {
        const changed = Buffer.from(JSON.stringify({ ...payload, [field]: flip(payload[field]) })).toString('base64url')
        assert.throws(() => encrypter.decryptString(changed), DecryptError, field)
    }
    for (const changed of [
        { ...payload, k: '00000000' },
        { ...payload, v: 2 },
        { ...payload, c: 5 },
    ]) {
        assert.throws(() => encrypter.decryptString(Buffer.from(JSON.stringify(changed)).toString('base64url')), DecryptError)
    }
    assert.throws(() => encrypter.decryptString('not even base64 json'), {
        code: 'E_DECRYPT',
        message:
            'The payload could not be decrypted: it was changed, or it was made with a key this application does not have (APP_KEY or APP_PREVIOUS_KEYS).',
    })
})

test('a value made with a rotated-out key still decrypts and verifies; new values use the new key', () => {
    const old = new Encrypter(key)
    const payload = old.encrypt({ a: 1 })
    const signature = old.sign('/download/1')
    const rotated = new Encrypter(randomBytes(32), [key])
    assert.deepEqual(rotated.decrypt(payload), { a: 1 })
    assert.equal(rotated.verify('/download/1', signature), true)
    assert.notEqual(rotated.keyId, old.keyId)
    assert.throws(() => old.decrypt(rotated.encrypt({ b: 2 })), DecryptError)
})

test('each purpose has its own sub-keys', () => {
    const encrypter = new Encrypter(key)
    const cookies = encrypter.forPurpose('cookies')
    const session = encrypter.forPurpose('session')
    assert.throws(() => session.decryptString(cookies.encryptString('x')), DecryptError)
    assert.equal(cookies.verify('text', session.sign('text')), false)
    assert.equal(encrypter.forPurpose('cookies').decryptString(cookies.encryptString('x')), 'x')
})

test('signatures verify, and a wrong one does not', () => {
    const encrypter = new Encrypter(key)
    const signature = encrypter.sign('/unsubscribe/7')
    assert.equal(encrypter.verify('/unsubscribe/7', signature), true)
    assert.equal(encrypter.verify('/unsubscribe/8', signature), false)
    assert.equal(encrypter.verify('/unsubscribe/7', 'short'), false)
})

test('fromConfig needs a key', () => {
    assert.throws(() => Encrypter.fromConfig({ key: '', previousKeys: [] }), {
        code: 'E_MISSING_APP_KEY',
        message: 'APP_KEY is missing. Generate one with: npx mimar key:generate',
    })
    assert.throws(() => Encrypter.fromConfig({ key: generateKey(), previousKeys: ['bad'] }), { message: /^APP_PREVIOUS_KEYS must be/ })
})
