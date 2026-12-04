import { ModelQuery, type QueryModel } from './query.ts';
/** A related row's key, as `attach()` and its siblings take and report it. */
export type RelatedKey = number | string | bigint;
/** What `sync()` changed: the keys linked, unlinked, and those whose pivot columns it updated. */
export interface SyncChanges {
    readonly attached: RelatedKey[];
    readonly detached: RelatedKey[];
    readonly updated: RelatedKey[];
}
/** What `toggle()` changed. */
export interface ToggleChanges {
    readonly attached: RelatedKey[];
    readonly detached: RelatedKey[];
}
/** One relationship of one row, as a query of the related rows: `post.related('comments').where(…).get()`. */
export declare class RelationQuery extends ModelQuery {
    #private;
    /**
     * Creates a related row that points at this one: `post.related('comments').create({ body })` sets `postId`. For
     * hasMany and hasOne.
     */
    create(values: unknown): Promise<object>;
    /**
     * Links related rows through the pivot table: `attach([1, 2])`, `attach(tag, { note: '…' })`, or
     * `attach(new Map([[1, { note: '…' }]]))`. A row already linked is linked again, as the pivot's keys allow.
     */
    attach(ids: unknown, values?: unknown): Promise<void>;
    /** Unlinks related rows: `detach([2])`, or every one with `detach()`. Returns the number unlinked. */
    detach(ids?: unknown): Promise<number>;
    /**
     * Makes the linked rows exactly these: links the missing, unlinks the others, and writes the pivot columns given
     * for those already linked when they differ. In one transaction.
     */
    sync(ids: unknown): Promise<SyncChanges>;
    /** Links the rows not linked and unlinks those that are, in one transaction. `values` go on the rows it links. */
    toggle(ids: unknown, values?: unknown): Promise<ToggleChanges>;
}
/** `row.related(name)`: the relationship's rows as a query, limited to the row, with the writes its kind allows. */
export declare function relationQuery(parent: QueryModel, row: object, name: string, connection: string | undefined): RelationQuery;
