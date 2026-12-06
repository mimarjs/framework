import { listen } from 'mimarjs/events'
import { seen } from '../../seen.ts'
import { OrderPlaced } from '../events/orders.ts'

export const updateStats = listen(
    OrderPlaced,
    ({ total }) => {
        seen.push(`updateStats:${total}`)
    },
    { queue: 'low', tries: 3 },
)
