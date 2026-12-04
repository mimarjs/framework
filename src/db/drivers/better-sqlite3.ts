// SQLite on the `better-sqlite3` package instead of `node:sqlite`: the fallback named in ADR-10 should `node:sqlite`
// change or stall. It shares everything with the built-in driver except opening the database, and runs the same
// conformance suite. Use it with `sqliteDriver` semantics: `betterSqliteDriver()` where a driver factory is taken.
import type { Driver } from '../contract.ts'
import { MissingDriverPackageError } from '../errors.ts'
import { type SqliteHandle, type SqliteOpener, type SqliteStatement, sqliteDriver } from './sqlite.ts'

interface BetterStatement {
    readonly reader: boolean
    safeIntegers(enabled: boolean): unknown
    columns(): { name: string; type: string | null }[]
    all(...values: unknown[]): unknown[]
    run(...values: unknown[]): { changes: number | bigint; lastInsertRowid: number | bigint }
    iterate(...values: unknown[]): Iterable<unknown>
}

interface BetterDatabase {
    prepare(sql: string): BetterStatement
    exec(sql: string): unknown
    close(): unknown
}

type BetterConstructor = new (path: string, options: { readonly: boolean; timeout: number }) => BetterDatabase

function adapt(database: BetterDatabase): SqliteHandle {
    return {
        prepare(sql: string): SqliteStatement {
            const statement = database.prepare(sql)
            return {
                setReadBigInts: (enabled) => {
                    if (statement.reader) statement.safeIntegers(enabled)
                },
                // better-sqlite3 has columns only for statements that return rows.
                columns: () => (statement.reader ? statement.columns() : []),
                all: (...values) => statement.all(...values),
                run: (...values) => statement.run(...values),
                iterate: (...values) => statement.iterate(...values),
            }
        },
        exec: (sql) => void database.exec(sql),
        close: () => void database.close(),
    }
}

async function load(): Promise<SqliteOpener> {
    const name = 'better-sqlite3'
    let Database: BetterConstructor
    try {
        const loaded = (await import(name)) as { default: BetterConstructor }
        Database = loaded.default
    } catch (error) {
        if ((error as { code?: string }).code === 'ERR_MODULE_NOT_FOUND')
            throw new MissingDriverPackageError('sqlite (better-sqlite3)', name)
        throw error
    }
    return (path, options) => adapt(new Database(path, { readonly: options.readOnly, timeout: options.timeoutMs }))
}

/** The SQLite driver on `better-sqlite3`. */
export function betterSqliteDriver(): Driver {
    return sqliteDriver({ load, packageName: 'better-sqlite3' })
}
