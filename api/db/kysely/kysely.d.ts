import { Kysely } from 'kysely';
import { MimarError } from '../../errors/index.ts';
/** Thrown by Kysely's transaction methods, which the bridge leaves to `db.transaction()`. */
export declare class KyselyTransactionError extends MimarError {
    constructor();
}
/**
 * A Kysely instance on the current connection (or `connection`), for the queries the query builder does not say well:
 * reports with many joins. `Database` describes the tables: `interface Database { orders: { id: number; … } }`.
 *
 * Its queries run in the current transaction, appear in the query log and convert values like every other query
 * (timestamps are `Temporal.Instant`). Call it where you query, inside a request, command, job or test.
 */
export declare function kysely<Database>(connection?: string): Kysely<Database>;
