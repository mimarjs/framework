// The part of pg's API the database benchmark uses. The framework declares its own driver types instead of depending on
// @types/pg.
declare module 'pg' {
    interface QueryResult<R> {
        rows: R[]
    }
    interface Queryable {
        query<R = Record<string, unknown>>(text: string, values?: readonly unknown[]): Promise<QueryResult<R>>
    }
    class Pool implements Queryable {
        constructor(options: { connectionString?: string | undefined; max?: number })
        query<R = Record<string, unknown>>(text: string, values?: readonly unknown[]): Promise<QueryResult<R>>
        end(): Promise<void>
    }
    class Client implements Queryable {
        constructor(options: { connectionString?: string | undefined })
        connect(): Promise<void>
        query<R = Record<string, unknown>>(text: string, values?: readonly unknown[]): Promise<QueryResult<R>>
        end(): Promise<void>
    }
    const pg: { Pool: typeof Pool; Client: typeof Client }
    export default pg
    export type { Client, Pool }
}
