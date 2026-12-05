// The events' types: the payload an event declares is the one dispatch() takes, its listeners receive and the fake
// checks; an event without a payload is dispatched with none; a model's events carry its row.
import { defineEvent, type EventPayload, events, listen } from '../../src/events/index.ts'
import { column, Model } from '../../src/model/index.ts'
import { assertTrue, type Equal } from '../../src/support/index.ts'

const OrderPlaced = defineEvent<{ orderId: number; total: number }>('orders.placed')
const CacheCleared = defineEvent('cache.cleared')

assertTrue<Equal<EventPayload<typeof OrderPlaced>, { orderId: number; total: number }>>()

async function dispatching() {
    await OrderPlaced.dispatch({ orderId: 1, total: 10 })
    OrderPlaced.dispatchLater({ orderId: 1, total: 10 })
    // @ts-expect-error the payload is required
    await OrderPlaced.dispatch()
    // @ts-expect-error total is missing
    await OrderPlaced.dispatch({ orderId: 1 })
    // @ts-expect-error orderId is a number
    await OrderPlaced.dispatch({ orderId: '1', total: 10 })
    await CacheCleared.dispatch()
}
void dispatching

listen(OrderPlaced, (payload) => {
    assertTrue<Equal<typeof payload, { orderId: number; total: number }>>()
})
listen(OrderPlaced, async ({ total }) => void total, { queue: 'low', tries: 3, backoff: ['10s', '1 minute'], timeout: '2 minutes' })
listen(OrderPlaced, () => {}, { atDispatch: true })
// @ts-expect-error the listener reads a property the payload does not have
listen(OrderPlaced, ({ customer }) => void customer)

class Post extends Model('posts', { id: column.id(), title: column.string() }) {}
listen(Post.created, ({ model }) => {
    assertTrue<Equal<typeof model.title, string>>()
    assertTrue<Equal<typeof model.id, number>>()
})
listen(Post.updated, ({ changed }) => {
    assertTrue<Equal<typeof changed, readonly ('id' | 'title')[]>>()
})
listen(Post.deleted, ({ model }) => void model.id)

const fired = events.fake([OrderPlaced])
fired.assertDispatched(OrderPlaced, (payload) => payload.total > 0)
fired.assertNotDispatched(Post.created, ({ model }) => model.title === '')
assertTrue<Equal<ReturnType<typeof fired.dispatched<{ orderId: number; total: number }>>, { orderId: number; total: number }[]>>()
