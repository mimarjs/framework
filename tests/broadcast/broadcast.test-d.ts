// The broadcasting proofs: `on`, `with` and the channel callbacks are typed from the payload and the pattern; a payload
// that is not an object needs `with`; `on` gives channels made by the helpers; a presence callback gives the member or
// false; dispatch takes { toOthers } after the payload; the fake's checks see the data and the channels.
import { type BroadcastChannel, broadcast, type Channels, channel, presenceChannel, privateChannel } from 'mimarjs/broadcast'
import { defineEvent } from 'mimarjs/events'
import { assertTrue, assertType, type Equal } from '../../src/support/index.ts'
import type { User } from '../auth/fixture.ts'

const OrderShipped = defineEvent<{ orderId: number; trackingUrl: string }>('orders.shipped', {
    broadcast: {
        on: (payload) => {
            assertTrue<Equal<typeof payload, { orderId: number; trackingUrl: string }>>()
            return privateChannel(`orders.${payload.orderId}`)
        },
        with: (payload) => ({ trackingUrl: payload.trackingUrl }),
        as: 'OrderShipped',
    },
})
defineEvent<{ room: number }>('rooms.updated', {
    broadcast: { on: (payload) => [channel('rooms'), presenceChannel(`rooms.${payload.room}`)] },
})
defineEvent('cache.cleared', { broadcast: { on: () => channel('cache') } })
defineEvent<number>('counts.changed', { broadcast: { on: () => channel('counts'), with: (count) => ({ count }) } })

// @ts-expect-error a payload that is not an object says what subscribers receive, with `with`
defineEvent<number>('counts.bare', { broadcast: { on: () => channel('counts') } })
// @ts-expect-error a list too
defineEvent<string[]>('tags.bare', { broadcast: { on: () => channel('tags') } })
// @ts-expect-error `on` gives channels made by the helpers, not names
defineEvent<{ id: number }>('named', { broadcast: { on: () => 'orders' } })
// @ts-expect-error the payload's fields are checked
defineEvent<{ id: number }>('typo', { broadcast: { on: (payload) => privateChannel(`orders.${payload.orderId}`) } })

assertType<BroadcastChannel | readonly BroadcastChannel[]>(OrderShipped.broadcast!.on({ orderId: 1, trackingUrl: '' }))

export async function dispatching() {
    await OrderShipped.dispatch({ orderId: 1, trackingUrl: 'https://track.example/1' })
    await OrderShipped.dispatch({ orderId: 1, trackingUrl: 'https://track.example/1' }, { toOthers: true })
    OrderShipped.dispatchLater({ orderId: 1, trackingUrl: '' }, { toOthers: true })
    // @ts-expect-error the options are { toOthers }
    await OrderShipped.dispatch({ orderId: 1, trackingUrl: '' }, { others: true })
    // @ts-expect-error the payload comes first
    await OrderShipped.dispatch({ toOthers: true })

    await broadcast.send(privateChannel('orders.1'), 'OrderShipped', { orderId: 1 }, { toOthers: true })
    await broadcast.send([channel('a'), channel('b')], 'Pinged')
    // @ts-expect-error channels, not names
    await broadcast.send('orders', 'OrderShipped')

    const broadcasts = broadcast.fake()
    broadcasts.assertBroadcast(OrderShipped, (data, channels) => {
        assertType<Readonly<Record<string, unknown>>>(data)
        assertType<readonly string[]>(channels)
        return channels.includes('private-orders.1')
    })
    broadcasts.assertBroadcastOn('OrderShipped', 'private-orders.1').assertCount(1)
}

export default (channels: Channels) => {
    channels.private('orders.{order}', (user, params) => {
        assertTrue<Equal<typeof user, User>>()
        assertTrue<Equal<typeof params, Readonly<{ order: string }>>>()
        return Number(params.order) === user.id
    })
    channels.private('teams.{team}.projects.{project}', async (_user, { team, project }) => team === project)
    // @ts-expect-error the pattern names no {room}
    channels.private('orders.{order}', (_user, { room }) => room === '1')
    // @ts-expect-error a private callback says yes or no
    channels.private('orders.{order}', () => ({ id: 1 }))
    channels.presence('rooms.{room}', (user, { room }) => ({ id: user.id, name: user.name, room }))
    channels.presence('lobby.{floor}', async (user, { floor }) => {
        await Promise.resolve()
        return floor === '1' ? { id: user.id } : false
    })
    channels.presence('closed', () => false)
    // @ts-expect-error a presence callback gives the member's details, or false
    channels.presence('rooms.{room}', () => true)
}
