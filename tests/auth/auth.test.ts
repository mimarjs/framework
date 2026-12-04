// Session authentication on SQLite. PostgreSQL and MySQL run the same suite from the integration database tests.
import { testSessionAuth } from './session-auth.ts'

testSessionAuth('sqlite', { DB_CONNECTION: 'sqlite', DB_DATABASE: ':memory:' })
