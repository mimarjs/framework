// The statements a test ran, for `app.queryLog()` and `app.expectQueryCount()`: every statement published on
// `mimar:db.query` from a unit of work of the test's application, without transaction control and without the
// harness's own.
import { databaseQueryChannel, type QueryEvent } from '../db/index.ts'
import { currentScope } from '../scope/index.ts'
import { harnessSlot } from './database.ts'

/** Statements that only start or end a transaction or a savepoint. */
const transactionControl = /^\s*(begin|start\s+transaction|commit|rollback|savepoint|release|set\s+transaction)\b/i

/** The statements of one test application, recorded from its creation until it closes. */
export class QueryLog {
    readonly #entries: QueryEvent[] = []
    readonly #handlers: { start(event: QueryEvent): void }

    constructor(app: object) {
        this.#handlers = {
            start: (event) => {
                if (currentScope()?.app !== app || harnessSlot.get() === true || transactionControl.test(event.sql)) return
                this.#entries.push(event)
            },
        }
        databaseQueryChannel.subscribe(this.#handlers)
    }

    get entries(): readonly QueryEvent[] {
        return this.#entries
    }

    /** Called when the application closes. */
    close(): void {
        databaseQueryChannel.unsubscribe(this.#handlers)
    }
}
