// The `events` helper: the current application's events, for code that runs in its scope. Events are dispatched from
// their definitions (`OrderPlaced.dispatch(…)`); this is for the rest, which in this version is the fake.
import { currentApplication } from '../scope/index.ts'
import type { AnyEvent } from './event.ts'
import type { EventFake } from './fake.ts'
import { EventManager } from './manager.ts'

export const events = Object.freeze({
    /**
     * Catches dispatched events instead of running their listeners, for the rest of the test: `const fired =
     * events.fake()`, or `events.fake([OrderPlaced])` to catch only some.
     */
    fake: (only?: readonly AnyEvent[]): EventFake => currentApplication('events.fake()').resolve(EventManager).fake(only),
})
