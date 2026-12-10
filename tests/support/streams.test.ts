// responseBody(): a fetch response's body handed on without the response.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { responseBody } from '../../src/support/index.ts'

describe('responseBody()', () => {
    test('gives the whole body, read only when asked', async () => {
        const response = new Response('every byte')
        const body = responseBody(response)!
        assert.notEqual(body, response.body)
        assert.equal(response.body!.locked, false)
        assert.equal(await new Response(body).text(), 'every byte')
        assert.equal(response.bodyUsed, true)
    })

    test("cancelling it cancels the response's body, read or not", async () => {
        const unread = new Response('never read')
        await responseBody(unread)!.cancel()
        assert.equal(unread.bodyUsed, true)
        const started = new Response(new Blob([new Uint8Array(4), new Uint8Array(4)]).stream())
        const reader = responseBody(started)!.getReader()
        await reader.read()
        await reader.cancel()
        assert.equal(started.body!.locked, true)
        assert.equal(started.bodyUsed, true)
    })

    test('a body that is missing, being read or read is given as it is', async () => {
        assert.equal(responseBody(new Response(null)), null)
        const locked = new Response('locked')
        locked.body!.getReader()
        assert.equal(responseBody(locked), locked.body)
        const used = new Response('used')
        await used.text()
        assert.equal(responseBody(used), used.body)
    })
})
