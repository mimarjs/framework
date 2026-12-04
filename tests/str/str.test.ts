import assert from 'node:assert/strict'
import { test } from 'node:test'
import { camel, escapeHtml, kebab, limit, mask, matches, random, slug, snake, studly, title, ulid, uuid } from '../../src/str/str.ts'

test('case conversions', () => {
    assert.equal(slug('Hello World! Ça va?'), 'hello-world-ca-va')
    assert.equal(snake('publishedAt'), 'published_at')
    assert.equal(snake('HTMLParser'), 'html_parser')
    assert.equal(kebab('published_at'), 'published-at')
    assert.equal(camel('published_at'), 'publishedAt')
    assert.equal(camel('Blog post'), 'blogPost')
    assert.equal(studly('blog_post'), 'BlogPost')
    assert.equal(title("the quick brown fox's den"), "The Quick Brown Fox's Den")
})

test('limit and mask', () => {
    assert.equal(limit('The quick brown fox', 9), 'The quick…')
    assert.equal(limit('short', 10), 'short')
    assert.equal(mask('4242424242424242', '*', 0, 12), '************4242')
    assert.equal(mask('secret@example.test', '*', -12), 'secret@************')
})

test('random strings are URL-safe and of the requested length', () => {
    for (const length of [1, 16, 32, 64]) {
        const value = random(length)
        assert.equal(value.length, length)
        assert.match(value, /^[A-Za-z0-9_-]+$/)
    }
    assert.notEqual(random(), random())
})

test('uuid is version 7 and ordered by time', () => {
    const first = uuid(1_700_000_000_000)
    const second = uuid(1_700_000_000_001)
    assert.match(first, /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    assert.ok(first < second)
    assert.equal(first.slice(0, 13), '018bcfe5-6800')
})

test('ulid is 26 Crockford characters and ordered by time', () => {
    const first = ulid(1_700_000_000_000)
    assert.match(first, /^[0-9A-HJKMNP-TV-Z]{26}$/)
    assert.equal(first.slice(0, 10), '01HF7YAT00')
    assert.ok(first < ulid(1_700_000_000_001))
})

test('matches with wildcards', () => {
    assert.equal(matches('admin/*', 'admin/users/1'), true)
    assert.equal(matches('admin/*', 'public/admin'), false)
    assert.equal(matches(['/webhooks/*', '/health'], '/health'), true)
    assert.equal(matches('a.b', 'aXb'), false)
})

test('escapeHtml', () => {
    assert.equal(escapeHtml(`<a href="x" title='y'>&</a>`), '&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;&lt;/a&gt;')
})
