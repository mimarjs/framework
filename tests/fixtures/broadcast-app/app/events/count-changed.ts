import { channel } from 'mimarjs/broadcast'
import { defineEvent } from 'mimarjs/events'

/** A payload that is not an object, so its data comes from `with`; on its own queue. */
export const CountChanged = defineEvent<number>('counts.changed', {
    broadcast: { on: () => channel('counts'), with: (count) => ({ count }), queue: 'broadcasts' },
})
