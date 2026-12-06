// The event stream parser: line endings split across chunks, comments, multi-line data, ids, types, the byte order
// mark, and an event cut off by the end of the stream.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseEvents } from '../../src/http-client/events.ts'

function body(...chunks: string[]): ReadableStream<Uint8Array> {
    return new ReadableStream({
        start(controller) {
            for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk))
            controller.close()
        },
    })
}

async function events(...chunks: string[]) {
    const seen: { event: string; data: string; id: string | null }[] = []
    for await (const event of parseEvents(body(...chunks))) seen.push({ event: event.event, data: event.data, id: event.id })
    return seen
}

test('a blank line ends an event; data lines join with line feeds; the event type defaults to message', async () => {
    assert.deepEqual(await events('data: one\n\nevent: update\ndata: two\ndata:  three\n\n'), [
        { event: 'message', data: 'one', id: null },
        { event: 'update', data: 'two\n three', id: null },
    ])
})

test('CR, LF and CRLF all end lines, even when a CRLF is split between chunks', async () => {
    assert.deepEqual(await events('data: a\r', '\n\r', '\ndata: b\r\rdata: c\n', '\n'), [
        { event: 'message', data: 'a', id: null },
        { event: 'message', data: 'b', id: null },
        { event: 'message', data: 'c', id: null },
    ])
})

test('comments and unknown fields are skipped; an event without data is not dispatched', async () => {
    assert.deepEqual(await events(': keep-alive\n\nretry: 3000\nfoo: bar\n\nevent: ping\n\ndata\n\n'), [
        { event: 'message', data: '', id: null },
    ])
})

test('the last id is remembered for later events; an id with NUL is ignored', async () => {
    assert.deepEqual(await events('id: 1\ndata: a\n\ndata: b\n\nid: x\0y\ndata: c\n\nid\ndata: d\n\n'), [
        { event: 'message', data: 'a', id: '1' },
        { event: 'message', data: 'b', id: '1' },
        { event: 'message', data: 'c', id: '1' },
        { event: 'message', data: 'd', id: '' },
    ])
})

test('a byte order mark at the start is dropped, and multi-byte characters split between chunks survive', async () => {
    const bytes = new TextEncoder().encode('﻿data: héllo\n\n')
    const stream = new ReadableStream<Uint8Array>({
        start(controller) {
            controller.enqueue(bytes.slice(0, 11))
            controller.enqueue(bytes.slice(11))
            controller.close()
        },
    })
    const seen: string[] = []
    for await (const event of parseEvents(stream)) seen.push(event.data)
    assert.deepEqual(seen, ['héllo'])
})

test('an event cut off by the end of the stream is dropped', async () => {
    assert.deepEqual(await events('data: done\n\ndata: partial'), [{ event: 'message', data: 'done', id: null }])
})

test('json() parses the data, and says when it is not JSON', async () => {
    const parsed = []
    for await (const event of parseEvents(body('data: {"a":1}\n\nevent: delta\ndata: nope\n\n'))) parsed.push(event)
    const [good, bad] = parsed
    assert.deepEqual(good!.json(), { a: 1 })
    assert.throws(() => bad!.json(), {
        code: 'E_HTTP_CLIENT_INVALID_JSON',
        message: `The delta event's data is not JSON: Unexpected token 'o', "nope" is not valid JSON`,
    })
})
