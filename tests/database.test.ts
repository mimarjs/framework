// The database drivers against real databases, through the conformance suite. SQLite always runs; PostgreSQL and
// MySQL run when TEST_DATABASES names them (`pnpm test:db`), against TEST_POSTGRES_URL and TEST_MYSQL_URL.
import { testDatabaseDriver } from 'mimar/testing/conformance'

const databases = new Set((process.env.TEST_DATABASES ?? 'sqlite').split(',').map((name) => name.trim()))

testDatabaseDriver('sqlite', { connection: { driver: 'sqlite', database: 'conformance.sqlite' } })

if (databases.has('postgres')) {
    testDatabaseDriver('pgsql', {
        connection: { url: process.env.TEST_POSTGRES_URL ?? 'postgres://mimar:mimar@127.0.0.1:55432/mimar_test' },
    })
}
if (databases.has('mysql')) {
    testDatabaseDriver('mysql', { connection: { url: process.env.TEST_MYSQL_URL ?? 'mysql://mimar:mimar@127.0.0.1:53306/mimar_test' } })
}
