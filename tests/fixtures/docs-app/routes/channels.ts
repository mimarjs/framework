import type { Channels } from 'mimarjs/broadcast'
import { Order } from 'app/models/order'

export default (channel: Channels) => {
    channel.private('orders.{order}', async (user, { order }) => (await Order.find(order))?.userId === user.id)
}
