// Fuzz tests for the Pusher protocol frames a browser or another server sends, and for the messages processes send
// each other through Redis. Whatever the text, reading it never throws: a frame is one of the known kinds or invalid, a
// subscription keeps its channel data exactly as sent (the signature covers it), a message between processes is one a
// process would send or nothing, and nothing reaches Object.prototype.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { channelKind, memberChange, parseMessage } from '../../src/reverb/protocol.ts'
import { readBackplaneMessage } from '../../src/reverb/scaling.ts'
import { ascii, forAll, hostile, type Random } from '../fixtures/fuzz.ts'

const events = [
    'pusher:subscribe',
    'pusher:unsubscribe',
    'pusher:ping',
    'pusher:pong',
    'pusher:signin',
    'pusher:',
    'client-typing',
    'client-',
    'message',
    'pusher_internal:member_added',
    'pusher_internal:member_removed',
    '__proto__',
    'constructor',
]
const channels = ['chat', 'private-orders.1', 'presence-room', 'private-encrypted-x', 'cache-news', 'private-', '', '__proto__']

function scalar(random: Random): unknown {
    return random.pick([null, true, 0, 1, -1, 1e308, '', [], {}, random.string(hostile, 8), random.string(ascii, 4)])
}

function member(random: Random): unknown {
    if (random.chance(0.2)) return scalar(random)
    const data: Record<string, unknown> = {}
    if (random.chance(0.8)) data.user_id = random.pick([1, '1', 'admin', null, { id: 1 }, [1], random.string(hostile, 4)])
    if (random.chance(0.5)) data.user_info = random.pick([{ name: 'a' }, null, 'x', [1]])
    // Written into the text as `__proto__` by frame().
    if (random.chance(0.1)) data.polluted_key = { polluted: true }
    return data
}

function frame(random: Random): string {
    if (random.chance(0.15)) return random.string([...hostile, '{', '}', '"', ':', ','], 40)
    const message: Record<string, unknown> = {}
    if (random.chance(0.95)) message.event = random.chance(0.9) ? random.pick(events) : scalar(random)
    if (random.chance(0.6)) message.channel = random.chance(0.8) ? random.pick(channels) : scalar(random)
    if (random.chance(0.9)) {
        const data: Record<string, unknown> = {}
        if (random.chance(0.8)) data.channel = random.chance(0.8) ? random.pick(channels) : scalar(random)
        if (random.chance(0.5)) data.auth = random.chance(0.8) ? `key:${random.string(ascii, 8)}` : scalar(random)
        if (random.chance(0.5)) data.channel_data = random.chance(0.7) ? JSON.stringify(member(random)) : scalar(random)
        if (random.chance(0.3)) Object.assign(data, member(random))
        const kind = random.int(4)
        message.data = kind === 0 ? JSON.stringify(data) : kind === 1 ? data : kind === 2 ? scalar(random) : random.string(hostile, 6)
    }
    // JSON.stringify drops a `__proto__` key set by assignment, so write such keys into the text.
    return JSON.stringify(message).replaceAll('"polluted_key"', '"__proto__"')
}

describe('Pusher frames', () => {
    test('any frame reads as a known kind or as invalid, and a subscription keeps its channel data as sent', async () => {
        const kinds = ['ping', 'pong', 'subscribe', 'unsubscribe', 'client', 'ignored', 'invalid']
        await forAll(frame, (text) => {
            const message = parseMessage(text)
            assert.ok(kinds.includes(message.kind), message.kind)
            if (message.kind === 'subscribe') {
                assert.equal(typeof message.channel, 'string')
                const sent = JSON.parse(text) as { data: unknown }
                const data = (typeof sent.data === 'string' ? JSON.parse(sent.data) : sent.data) as { channel_data?: unknown }
                assert.equal(message.channelData, data.channel_data ?? null)
                if (message.member !== null) assert.ok(message.member.key === null || typeof message.member.key === 'string')
            }
            if (message.kind === 'client') assert.ok(message.event.startsWith('client-') && typeof message.channel === 'string')
            assert.deepEqual(Object.keys(Object.prototype), [])
        })
    })

    test('any message between servers reads as a member change or as nothing', async () => {
        await forAll(frame, (text) => {
            const change = memberChange(text)
            if (change !== null) assert.ok(typeof change.added === 'boolean' && typeof change.key === 'string')
        })
    })

    test('any message on the scaling channel reads as one a process sends, or as nothing', async () => {
        const kinds = ['deliver', 'terminate', 'other', '__proto__', 5, null]
        await forAll(
            (random) => {
                if (random.chance(0.2)) return random.string([...hostile, '{', '}', '"', ':', ','], 40)
                const message: Record<string, unknown> = {}
                if (random.chance(0.9)) message.kind = random.pick(kinds)
                for (const field of ['server', 'app', 'channel', 'text', 'except', 'user']) {
                    if (random.chance(0.7)) message[field] = random.chance(0.8) ? random.string(hostile, 6) : scalar(random)
                }
                return random.chance(0.1) ? JSON.stringify([message]) : JSON.stringify(message)
            },
            (text) => {
                const message = readBackplaneMessage(text)
                if (message === null) return
                assert.ok(typeof message.server === 'string' && typeof message.app === 'string')
                if (message.kind === 'deliver') {
                    assert.ok(typeof message.channel === 'string' && typeof message.text === 'string')
                    assert.ok(message.except === null || typeof message.except === 'string')
                } else {
                    assert.equal(message.kind, 'terminate')
                    assert.equal(typeof message.user, 'string')
                }
            },
        )
    })

    test('every channel name has a kind', async () => {
        await forAll(
            (random) => random.string([...hostile, 'private-', 'presence-', 'private-encrypted-', 'cache-'], 6),
            (name) => assert.ok(['public', 'private', 'presence'].includes(channelKind(name))),
        )
    })
})
