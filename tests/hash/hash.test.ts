import assert from 'node:assert/strict'
import { test } from 'node:test'
import { inspect } from 'node:util'
import { Hasher, Password } from '../../src/hash/hash.ts'

test('make produces an argon2id PHC string that checks', async () => {
    const hasher = new Hasher('low')
    const hashed = await hasher.make(new Password('correct horse battery staple'))
    assert.match(hashed, /^\$argon2id\$v=19\$m=1024,t=1,p=1\$[A-Za-z0-9+/]{22}\$[A-Za-z0-9+/]{43}$/)
    assert.equal(await hasher.check(new Password('correct horse battery staple'), hashed), true)
    assert.equal(await hasher.check(new Password('wrong'), hashed), false)
    assert.notEqual(await hasher.make(new Password('same')), await hasher.make(new Password('same')))
})

test('checks a hash made by the Argon2 reference implementation (PHC interoperability)', async () => {
    // The example in the reference implementation's README: echo -n "password" | argon2 somesalt -t 2 -m 16 -p 4 -l 24
    const reference = '$argon2i$v=19$m=65536,t=2,p=4$c29tZXNhbHQ$RdescudvJCsgt3ub+b+dWRWJTmaaJObG'
    const hasher = new Hasher('low')
    assert.equal(await hasher.check(new Password('password'), reference), true)
    assert.equal(await hasher.check(new Password('Password'), reference), false)
    assert.equal(hasher.needsRehash(reference), true)
})

test('needsRehash after the preset changes', async () => {
    const low = await new Hasher('low').make(new Password('x'))
    assert.equal(new Hasher('low').needsRehash(low), false)
    assert.equal(new Hasher('standard').needsRehash(low), true)
    assert.equal(await new Hasher('standard').check(new Password('x'), low), true)
})

test('needsRehash for argon2i and argon2d, even with the current parameters', async () => {
    const low = await new Hasher('low').make(new Password('x'))
    for (const variant of ['argon2i', 'argon2d']) {
        assert.equal(new Hasher('low').needsRehash(low.replace('$argon2id$', `$${variant}$`)), true, variant)
    }
})

test('a stored hash that shares only part of the right tag does not check', async () => {
    const hasher = new Hasher('low')
    const hashed = await hasher.make(new Password('x'))
    const [, algorithm, version, parameters, salt, tag] = hashed.split('$')
    const bytes = Buffer.from(tag!, 'base64')
    const withTag = (changed: Buffer) => ['', algorithm, version, parameters, salt, changed.toString('base64').replace(/=+$/, '')].join('$')
    for (const length of [16, 31]) {
        assert.equal(await hasher.check(new Password('x'), withTag(bytes.subarray(0, length))), false, `the first ${length} bytes`)
    }
    const lastChanged = Buffer.from(bytes)
    lastChanged[31] = lastChanged[31]! ^ 1
    assert.equal(await hasher.check(new Password('x'), withTag(lastChanged)), false, 'all but the last byte')
})

test('a stored hash with parameters out of range is a clear error, before any work', async () => {
    const hasher = new Hasher('low')
    const hashed = await hasher.make(new Password('x'))
    const [, algorithm, version, parameters, salt, tag] = hashed.split('$')
    const base64 = (length: number) => Buffer.alloc(length, 7).toString('base64').replace(/=+$/, '')
    const message =
        'This Argon2 hash has parameters outside the accepted range: memory from 8 KiB per lane up to 1 GiB (m=1048576), 1 to 16 passes (t), 1 to 16 lanes (p), a salt of at least 8 bytes and a hash of at least 16. Hash passwords with hash.make().'
    const cases: [string, string][] = [
        ['m=0', hashed.replace(/m=\d+/, 'm=0')],
        ['m=7', hashed.replace(/m=\d+/, 'm=7')],
        ['m=15 with p=2', hashed.replace(/m=\d+/, 'm=15').replace(/p=\d+/, 'p=2')],
        ['m over 1 GiB', hashed.replace(/m=\d+/, 'm=1048577')],
        ['m beyond any number', hashed.replace(/m=\d+/, 'm=99999999999999999999')],
        ['t=0', hashed.replace(/t=\d+/, 't=0')],
        ['t=17', hashed.replace(/t=\d+/, 't=17')],
        ['p=0', hashed.replace(/p=\d+/, 'p=0')],
        ['p=17', hashed.replace(/p=\d+/, 'p=17')],
        ['a 7-byte salt', ['', algorithm, version, parameters, base64(7), tag].join('$')],
        ['a 1-byte salt', ['', algorithm, version, parameters, base64(1), tag].join('$')],
        ['a 15-byte hash', ['', algorithm, version, parameters, salt, base64(15)].join('$')],
        ['a 4-byte hash', ['', algorithm, version, parameters, salt, base64(4)].join('$')],
    ]
    for (const [label, stored] of cases) {
        await assert.rejects(hasher.check(new Password('x'), stored), { code: 'E_INVALID_HASH', message }, label)
        assert.throws(() => hasher.needsRehash(stored), { code: 'E_INVALID_HASH' }, label)
    }
    // The limits themselves are accepted.
    const edge = ['', algorithm, version, 'm=16,t=1,p=2', base64(8), base64(16)].join('$')
    assert.equal(await hasher.check(new Password('x'), edge), false)
})

test('a value that is not a PHC string is a clear error', async () => {
    await assert.rejects(new Hasher('low').check(new Password('x'), '$2y$10$abcdefghijklmnopqrstuv'), {
        code: 'E_INVALID_HASH',
        message: 'This value is not an Argon2 hash in PHC format ($argon2id$v=19$m=…,t=…,p=…$salt$hash). Hash passwords with hash.make().',
    })
    await assert.rejects(new Hasher('low').make('plain' as never), { code: 'E_NOT_A_PASSWORD' })
})

test('a Password cannot be logged, serialized or printed by accident', () => {
    const password = new Password('hunter2')
    assert.equal(`${password}`, '[Password]')
    assert.equal(JSON.stringify({ password }), '{"password":"[Password]"}')
    assert.equal(inspect({ password }), '{ password: [Password] }')
    assert.equal(password.expose(), 'hunter2')
})

test('a user without a password matches no password, after the same work as a check', async () => {
    const hasher = new Hasher('low')
    assert.equal(await hasher.check(new Password(''), null), false)
    assert.equal(await hasher.check(new Password('anything'), null), false)
})
