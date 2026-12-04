// The database drivers against real databases, through the conformance suite. SQLite always runs, on `node:sqlite`
// and on the `better-sqlite3` fallback; PostgreSQL and MySQL run when TEST_DATABASES names them (`pnpm test:db`),
// against TEST_POSTGRES_URL and TEST_MYSQL_URL (by default CI's database services).
import { betterSqliteDriver } from 'mimar/db'
import { testDatabaseDriver } from 'mimar/testing/conformance'

const databases = new Set((process.env.TEST_DATABASES ?? 'sqlite').split(',').map((name) => name.trim()))

testDatabaseDriver('sqlite', { connection: { driver: 'sqlite', database: 'conformance.sqlite' } })
testDatabaseDriver('sqlite (better-sqlite3)', {
    connection: { driver: 'sqlite', database: 'conformance.sqlite' },
    driver: betterSqliteDriver,
})

if (databases.has('postgres')) {
    testDatabaseDriver('pgsql', {
        connection: { url: process.env.TEST_POSTGRES_URL ?? 'postgres://mimar:mimar@127.0.0.1:55432/mimar_test' },
    })
}
if (databases.has('mysql')) {
    testDatabaseDriver('mysql', { connection: { url: process.env.TEST_MYSQL_URL ?? 'mysql://mimar:mimar@127.0.0.1:53306/mimar_test' } })
}
