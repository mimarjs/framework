// The database drivers, the query builder's grammars, the schema builder, the migrator, the database session driver, the
// database cache store, the database queue driver, the Kysely bridge, stored notifications, feature flags, the workflow
// store and session authentication against real databases, through the conformance suites; and the workflow
// crash-injection suite.
// SQLite always runs, on `node:sqlite` and on the `better-sqlite3` fallback; PostgreSQL and MySQL run when
// TEST_DATABASES names them (`pnpm test:db`), against TEST_POSTGRES_URL and TEST_MYSQL_URL (by default CI's database
// services).
import { betterSqliteDriver } from 'mimarjs/db'
import {
    testDatabaseDriver,
    testFactories,
    testMigrator,
    testModels,
    testPagination,
    testQueryBuilder,
    testRelationships,
    testSchemaBuilder,
} from 'mimarjs/testing/conformance'
import { testSessionAuth } from '../auth/session-auth.ts'
import { testDatabaseCache } from './database-cache.ts'
import { testDatabaseQueue } from './database-queue.ts'
import { testDatabaseFeatures } from './database-features.ts'
import { testKysely } from './database-kysely.ts'
import { testDatabaseNotifications } from './database-notifications.ts'
import { testDatabaseSessions } from './database-sessions.ts'
import { testDatabaseWorkflows } from './database-workflows.ts'
import { testWorkflowCrashes } from './workflow-crashes.ts'

const databases = new Set((process.env.TEST_DATABASES ?? 'sqlite').split(',').map((name) => name.trim()))

testDatabaseDriver('sqlite', { connection: { driver: 'sqlite', database: 'conformance.sqlite' } })
testDatabaseDriver('sqlite (better-sqlite3)', {
    connection: { driver: 'sqlite', database: 'conformance.sqlite' },
    driver: betterSqliteDriver,
})
testQueryBuilder('sqlite', { connection: { driver: 'sqlite', database: 'conformance.sqlite' } })
testQueryBuilder('sqlite (better-sqlite3)', {
    connection: { driver: 'sqlite', database: 'conformance.sqlite' },
    driver: betterSqliteDriver,
})
testSchemaBuilder('sqlite', { connection: { driver: 'sqlite', database: 'conformance.sqlite' } })
testSchemaBuilder('sqlite (better-sqlite3)', {
    connection: { driver: 'sqlite', database: 'conformance.sqlite' },
    driver: betterSqliteDriver,
})
testMigrator('sqlite', { connection: { driver: 'sqlite', database: 'conformance.sqlite' } })
testModels('sqlite', { connection: { driver: 'sqlite', database: 'conformance.sqlite' } })
testRelationships('sqlite', { connection: { driver: 'sqlite', database: 'conformance.sqlite' } })
testPagination('sqlite', { connection: { driver: 'sqlite', database: 'conformance.sqlite' } })
testFactories('sqlite', { connection: { driver: 'sqlite', database: 'conformance.sqlite' } })
testDatabaseSessions('sqlite', { DB_CONNECTION: 'sqlite', DB_DATABASE: ':memory:' })
testDatabaseCache('sqlite', { DB_CONNECTION: 'sqlite', DB_DATABASE: ':memory:' })
testDatabaseQueue('sqlite', { DB_CONNECTION: 'sqlite', DB_DATABASE: ':memory:' })
testKysely('sqlite', { DB_CONNECTION: 'sqlite', DB_DATABASE: ':memory:' })
testDatabaseNotifications('sqlite', { DB_CONNECTION: 'sqlite', DB_DATABASE: ':memory:' })
testDatabaseFeatures('sqlite', { DB_CONNECTION: 'sqlite', DB_DATABASE: ':memory:' })
testDatabaseWorkflows('sqlite', { DB_CONNECTION: 'sqlite', DB_DATABASE: ':memory:' })
testWorkflowCrashes('sqlite', { DB_CONNECTION: 'sqlite', DB_DATABASE: ':memory:' })

if (databases.has('postgres')) {
    const connection = { url: process.env.TEST_POSTGRES_URL ?? 'postgres://mimar:mimar@127.0.0.1:55432/mimar_test' }
    testDatabaseDriver('pgsql', { connection })
    testQueryBuilder('pgsql', { connection })
    testSchemaBuilder('pgsql', { connection })
    testMigrator('pgsql', { connection })
    testModels('pgsql', { connection })
    testRelationships('pgsql', { connection })
    testPagination('pgsql', { connection })
    testFactories('pgsql', { connection })
    testDatabaseSessions('pgsql', { DATABASE_URL: connection.url })
    testDatabaseCache('pgsql', { DATABASE_URL: connection.url })
    testDatabaseQueue('pgsql', { DATABASE_URL: connection.url })
    testKysely('pgsql', { DATABASE_URL: connection.url })
    testDatabaseNotifications('pgsql', { DATABASE_URL: connection.url })
    testDatabaseFeatures('pgsql', { DATABASE_URL: connection.url })
    testDatabaseWorkflows('pgsql', { DATABASE_URL: connection.url })
    testWorkflowCrashes('pgsql', { DATABASE_URL: connection.url })
    testSessionAuth('pgsql', { DATABASE_URL: connection.url })
}
if (databases.has('mysql')) {
    const connection = { url: process.env.TEST_MYSQL_URL ?? 'mysql://mimar:mimar@127.0.0.1:53306/mimar_test' }
    testDatabaseDriver('mysql', { connection })
    testQueryBuilder('mysql', { connection })
    testSchemaBuilder('mysql', { connection })
    testMigrator('mysql', { connection })
    testModels('mysql', { connection })
    testRelationships('mysql', { connection })
    testPagination('mysql', { connection })
    testFactories('mysql', { connection })
    testDatabaseSessions('mysql', { DATABASE_URL: connection.url })
    testDatabaseCache('mysql', { DATABASE_URL: connection.url })
    testDatabaseQueue('mysql', { DATABASE_URL: connection.url })
    testKysely('mysql', { DATABASE_URL: connection.url })
    testDatabaseNotifications('mysql', { DATABASE_URL: connection.url })
    testDatabaseFeatures('mysql', { DATABASE_URL: connection.url })
    testDatabaseWorkflows('mysql', { DATABASE_URL: connection.url })
    testWorkflowCrashes('mysql', { DATABASE_URL: connection.url })
    testSessionAuth('mysql', { DATABASE_URL: connection.url })
}
