import type { AnyEvent } from './event.ts';
import type { EventFake } from './fake.ts';
export declare const events: Readonly<{
    /**
     * Catches dispatched events instead of running their listeners, for the rest of the test: `const fired =
     * events.fake()`, or `events.fake([OrderPlaced])` to catch only some.
     */
    fake: (only?: readonly AnyEvent[]) => EventFake;
}>;
