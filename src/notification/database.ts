// Stored notifications: the `database` channel writes one row per recipient to the `notifications` table, which
// `notifications.createTable()` makes in a migration. `notifications.for(user)` reads and marks a recipient's rows.
import { MimarError } from '../errors/index.ts'
import { column, isModel, Model, type Query, type RuntimeModel } from '../model/index.ts'
import type { CursorOptions, CursorPaginator, PageOptions, Paginator, SimplePaginator } from '../pagination/index.ts'
import type { Blueprint } from '../schema/index.ts'
import { schema } from '../schema/index.ts'
import { now } from '../time/index.ts'
import type { AnyNotification } from './notification.ts'

/** A row of the notifications table, as `notifications.for(user)` reads it. */
export class DatabaseNotification extends Model('notifications', {
    id: column.ulid(),
    /** The notification's name: `invoices.paid`, or its export's name. */
    type: column.string(),
    /** The recipient's model, by its table: `users`. */
    notifiableType: column.string(),
    notifiableId: column.string(),
    /** What the notification's `database` function returned. */
    data: column.json<Readonly<Record<string, unknown>>>(),
    readAt: column.timestamp().nullable(),
    createdAt: column.timestamp(),
}) {
    /** Whether it has been marked as read. */
    isRead(): boolean {
        return this.readAt !== null
    }

    /** Marks it as read now (if it was not), and gives it back as stored. */
    async markAsRead(): Promise<this> {
        return this.readAt === null ? this.update({ readAt: now() }) : this
    }

    /** Marks it as unread again. */
    async markAsUnread(): Promise<this> {
        return this.readAt === null ? this : this.update({ readAt: null })
    }
}

/** The table's columns, for `notifications.createTable()` or a migration that makes it by hand. */
export function notificationColumns(table: Blueprint): void {
    table.ulid('id').primary()
    table.string('type')
    table.string('notifiable_type')
    table.string('notifiable_id')
    table.json('data')
    table.timestamp('read_at').nullable()
    table.timestamp('created_at')
    table.index(['notifiable_type', 'notifiable_id'])
}

/** The model a recipient is an instance of, or null when it is not a model's row. */
export function modelOf(recipient: unknown): RuntimeModel | null {
    if (typeof recipient !== 'object' || recipient === null) return null
    const model = (recipient as { constructor?: unknown }).constructor
    return isModel(model) ? model : null
}

/** A model row's table and key, which identify it as a recipient. */
export function recipientKey(recipient: unknown, helper: string): { model: RuntimeModel; table: string; key: string | number } {
    const model = modelOf(recipient)
    const key = model === null ? undefined : (recipient as Record<string, unknown>)[model.primaryKey]
    if (model === null || (typeof key !== 'string' && typeof key !== 'number')) {
        throw new MimarError(
            'E_NOT_NOTIFIABLE',
            `${helper} takes a model's row, such as a User, saved so it has its key. Stored notifications belong to a row.`,
        )
    }
    return { model, table: model.table, key }
}

type Ids = string | readonly string[]

/**
 * One recipient's stored notifications: `notifications.for(user).unread().latest().paginate(20)`. Each call returns
 * a new query; nothing is read until `get`, `first`, `count` or a paginate method.
 */
export class NotificationQuery {
    readonly #table: string
    readonly #key: string
    readonly #filters: readonly ((query: Query<typeof DatabaseNotification>) => Query<typeof DatabaseNotification>)[]

    constructor(
        table: string,
        key: string,
        filters: readonly ((query: Query<typeof DatabaseNotification>) => Query<typeof DatabaseNotification>)[] = [],
    ) {
        this.#table = table
        this.#key = key
        this.#filters = filters
    }

    #with(filter: (query: Query<typeof DatabaseNotification>) => Query<typeof DatabaseNotification>): NotificationQuery {
        return new NotificationQuery(this.#table, this.#key, [...this.#filters, filter])
    }

    /** The recipient's rows with every filter applied: for anything this class does not offer. */
    query(): Query<typeof DatabaseNotification> {
        let query = DatabaseNotification.query().where('notifiableType', this.#table).where('notifiableId', this.#key)
        for (const filter of this.#filters) query = filter(query)
        return query
    }

    /** Only the rows not yet read. */
    unread(): NotificationQuery {
        return this.#with((query) => query.whereNull('readAt'))
    }

    /** Only the rows already read. */
    read(): NotificationQuery {
        return this.#with((query) => query.whereNotNull('readAt'))
    }

    /** Only the rows of one notification (or its name). */
    ofType(notification: AnyNotification | string): NotificationQuery {
        const type = typeof notification === 'string' ? notification : notification.name
        if (type === null) {
            throw new MimarError(
                'E_INVALID_NOTIFICATION',
                "ofType() takes a notification with a name, or the name its rows are stored under: ofType('invoices.paid').",
            )
        }
        return this.#with((query) => query.where('type', type))
    }

    /** Newest first. */
    latest(): NotificationQuery {
        return this.#with((query) => query.orderByDesc('createdAt').orderByDesc('id'))
    }

    /** Oldest first. */
    oldest(): NotificationQuery {
        return this.#with((query) => query.orderBy('createdAt').orderBy('id'))
    }

    /** At most `count` rows. */
    limit(count: number): NotificationQuery {
        return this.#with((query) => query.limit(count))
    }

    get(): Promise<DatabaseNotification[]> {
        return this.query().get()
    }

    first(): Promise<DatabaseNotification | null> {
        return this.query().first()
    }

    /** One row by its id, or null. */
    find(id: string): Promise<DatabaseNotification | null> {
        return this.query().where('id', id).first()
    }

    count(): Promise<number> {
        return this.query().count()
    }

    /** How many rows are not yet read, whatever the other filters. */
    unreadCount(): Promise<number> {
        return new NotificationQuery(this.#table, this.#key).unread().count()
    }

    paginate(perPage?: number, options?: PageOptions): Promise<Paginator<DatabaseNotification>> {
        return this.query().paginate(perPage, options)
    }

    simplePaginate(perPage?: number, options?: PageOptions): Promise<SimplePaginator<DatabaseNotification>> {
        return this.query().simplePaginate(perPage, options)
    }

    cursorPaginate(perPage?: number, options?: CursorOptions): Promise<CursorPaginator<DatabaseNotification>> {
        return this.query().cursorPaginate(perPage, options)
    }

    #only(ids: Ids | 'all'): Query<typeof DatabaseNotification> {
        if (ids === 'all') return this.query()
        const list = typeof ids === 'string' ? [ids] : [...ids]
        return this.query().whereIn('id', list)
    }

    /** Marks rows as read: one id, a list, or `'all'` (every row the query selects). Gives how many changed. */
    markAsRead(ids: Ids | 'all' = 'all'): Promise<number> {
        return this.#only(ids).whereNull('readAt').update({ readAt: now() })
    }

    /** Marks rows as unread again: one id, a list, or `'all'`. Gives how many changed. */
    markAsUnread(ids: Ids | 'all' = 'all'): Promise<number> {
        return this.#only(ids).whereNotNull('readAt').update({ readAt: null })
    }

    /** Deletes rows: one id, a list, or `'all'`. Gives how many were deleted. */
    delete(ids: Ids | 'all'): Promise<number> {
        return this.#only(ids).delete()
    }
}

/** Stored notifications. */
export const notifications = Object.freeze({
    /** A recipient's stored notifications: `notifications.for(user).unread().latest().paginate(20)`. */
    for: (recipient: object): NotificationQuery => {
        const { table, key } = recipientKey(recipient, 'notifications.for()')
        return new NotificationQuery(table, String(key))
    },
    /**
     * Makes the notifications table on the migration's connection. Call it in a migration:
     * `up: () => notifications.createTable()`.
     */
    createTable: (): Promise<void> => schema.create('notifications', notificationColumns),
})
