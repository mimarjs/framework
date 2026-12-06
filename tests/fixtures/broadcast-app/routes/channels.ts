import type { Channels } from 'mimarjs/broadcast'

/** Orders are their owner's; rooms let in everyone but Grace, showing their name; teams match up to the dot. */
export default (channel: Channels) => {
    channel.private('orders.{order}', (user, { order }) => Number(order) === user.id * 100)
    channel.private('teams.{team}.billing', async (_user, { team }) => team === 'acme')
    channel.presence('rooms.{room}', (user, { room }) => (user.name.startsWith('Grace') ? false : { id: user.id, name: user.name, room }))
}
