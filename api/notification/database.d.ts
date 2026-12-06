import { type Query, type RuntimeModel } from '../model/index.ts';
import type { CursorOptions, CursorPaginator, PageOptions, Paginator, SimplePaginator } from '../pagination/index.ts';
import type { Blueprint } from '../schema/index.ts';
import type { AnyNotification } from './notification.ts';
declare const DatabaseNotification_base: import("../model/types.ts").ModelClass<"notifications", {
    id: import("../model/columns.ts").KeyColumn;
    /** The notification's name: `invoices.paid`, or its export's name. */
    type: import("../model/columns.ts").Column<string, false, false, string, false>;
    /** The recipient's model, by its table: `users`. */
    notifiableType: import("../model/columns.ts").Column<string, false, false, string, false>;
    notifiableId: import("../model/columns.ts").Column<string, false, false, string, false>;
    /** What the notification's `database` function returned. */
    data: import("../model/columns.ts").Column<Readonly<Record<string, unknown>>, false, false, Readonly<Record<string, unknown>>, false>;
    readAt: import("../model/columns.ts").Column<Temporal.Instant, true, true, Temporal.Instant, false>;
    createdAt: import("../model/columns.ts").Column<Temporal.Instant, false, false, Temporal.Instant, false>;
}>;
/** A row of the notifications table, as `notifications.for(user)` reads it. */
export declare class DatabaseNotification extends DatabaseNotification_base {
    /** Whether it has been marked as read. */
    isRead(): boolean;
    /** Marks it as read now (if it was not), and gives it back as stored. */
    markAsRead(): Promise<this>;
    /** Marks it as unread again. */
    markAsUnread(): Promise<this>;
}
/** The table's columns, for `notifications.createTable()` or a migration that makes it by hand. */
export declare function notificationColumns(table: Blueprint): void;
/** The model a recipient is an instance of, or null when it is not a model's row. */
export declare function modelOf(recipient: unknown): RuntimeModel | null;
/** A model row's table and key, which identify it as a recipient. */
export declare function recipientKey(recipient: unknown, helper: string): {
    model: RuntimeModel;
    table: string;
    key: string | number;
};
type Ids = string | readonly string[];
/**
 * One recipient's stored notifications: `notifications.for(user).unread().latest().paginate(20)`. Each call returns
 * a new query; nothing is read until `get`, `first`, `count` or a paginate method.
 */
export declare class NotificationQuery {
    #private;
    constructor(table: string, key: string, filters?: readonly ((query: Query<typeof DatabaseNotification>) => Query<typeof DatabaseNotification>)[]);
    /** The recipient's rows with every filter applied: for anything this class does not offer. */
    query(): Query<typeof DatabaseNotification>;
    /** Only the rows not yet read. */
    unread(): NotificationQuery;
    /** Only the rows already read. */
    read(): NotificationQuery;
    /** Only the rows of one notification (or its name). */
    ofType(notification: AnyNotification | string): NotificationQuery;
    /** Newest first. */
    latest(): NotificationQuery;
    /** Oldest first. */
    oldest(): NotificationQuery;
    /** At most `count` rows. */
    limit(count: number): NotificationQuery;
    get(): Promise<DatabaseNotification[]>;
    first(): Promise<DatabaseNotification | null>;
    /** One row by its id, or null. */
    find(id: string): Promise<DatabaseNotification | null>;
    count(): Promise<number>;
    /** How many rows are not yet read, whatever the other filters. */
    unreadCount(): Promise<number>;
    paginate(perPage?: number, options?: PageOptions): Promise<Paginator<DatabaseNotification>>;
    simplePaginate(perPage?: number, options?: PageOptions): Promise<SimplePaginator<DatabaseNotification>>;
    cursorPaginate(perPage?: number, options?: CursorOptions): Promise<CursorPaginator<DatabaseNotification>>;
    /** Marks rows as read: one id, a list, or `'all'` (every row the query selects). Gives how many changed. */
    markAsRead(ids?: Ids | 'all'): Promise<number>;
    /** Marks rows as unread again: one id, a list, or `'all'`. Gives how many changed. */
    markAsUnread(ids?: Ids | 'all'): Promise<number>;
    /** Deletes rows: one id, a list, or `'all'`. Gives how many were deleted. */
    delete(ids: Ids | 'all'): Promise<number>;
}
/** Stored notifications. */
export declare const notifications: Readonly<{
    /** A recipient's stored notifications: `notifications.for(user).unread().latest().paginate(20)`. */
    for: (recipient: object) => NotificationQuery;
    /**
     * Makes the notifications table on the migration's connection. Call it in a migration:
     * `up: () => notifications.createTable()`.
     */
    createTable: () => Promise<void>;
}>;
export {};
