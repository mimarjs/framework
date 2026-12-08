// Password reset tokens as the cache keeps them.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { ResetTokens } from '../../src/auth/tokens.ts'
import { Cache, MemoryCacheStore } from '../../src/cache/index.ts'
import { TestClock } from '../../src/time/index.ts'

const lifetime = 60 * 60 * 1000

function tokens() {
    const clock = new TestClock()
    const cache = new Cache({ name: 'memory', store: new MemoryCacheStore(clock), prefix: '', clock })
    return { cache, resetTokens: new ResetTokens({ clock, cache: () => cache }) }
}

test('a token checks for its own address only', async () => {
    const { resetTokens } = tokens()
    assert.equal(await resetTokens.store('ada@example.com', 'the-token', lifetime), true)
    assert.equal(await resetTokens.check('ada@example.com', 'the-token', lifetime), true)
    assert.equal(await resetTokens.check('ada@example.com', 'another-token', lifetime), false)
    assert.equal(await resetTokens.check('bob@example.com', 'the-token', lifetime), false)
})

test('a cache entry whose hash is not a SHA-256 checks as false', async () => {
    const { cache, resetTokens } = tokens()
    await resetTokens.store('ada@example.com', 'the-token', lifetime)
    const key = `mimar:password-reset:${createHash('sha256').update('ada@example.com').digest('hex')}`
    const entry = await cache.get<{ hash: string; createdAt: number }>(key)
    assert.ok(entry !== null, 'the entry is where the test expects it')
    for (const hash of ['', 'short', `${entry.hash}00`, 'é'.repeat(32)]) {
        await cache.put(key, { ...entry, hash }, '1 hour')
        assert.equal(await resetTokens.check('ada@example.com', 'the-token', lifetime), false, JSON.stringify(hash))
    }
})
