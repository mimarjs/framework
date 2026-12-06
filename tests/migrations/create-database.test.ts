// `migrate` offers to create a database the server does not have: which connection failures mean that.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DatabaseUnavailableError, resolveConnection } from 'mimarjs/db'
import { isMissingDatabase } from '../../src/migrations/index.ts'

const config = resolveConnection('default', { url: 'postgres://user:secret@127.0.0.1:5432/shop' }, '/tmp')
const failure = (fields: Record<string, unknown>) => new DatabaseUnavailableError(config, Object.assign(new Error('failed'), fields))

test('a missing database is told apart from other connection failures', () => {
    assert.equal(isMissingDatabase(failure({ code: '3D000' })), true, 'PostgreSQL: database does not exist')
    assert.equal(isMissingDatabase(failure({ code: 'ER_BAD_DB_ERROR', errno: 1049 })), true, 'MySQL: unknown database')
    assert.equal(isMissingDatabase(failure({ code: 'ECONNREFUSED' })), false)
    assert.equal(isMissingDatabase(failure({ code: '28P01' })), false, 'a wrong password is not a missing database')
    assert.equal(isMissingDatabase(new Error('3D000')), false)
})
