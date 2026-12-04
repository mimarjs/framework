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
