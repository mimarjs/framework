import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { MysqlGrammar } from '../../src/db/grammars/mysql.ts'
import { PgsqlGrammar } from '../../src/db/grammars/pgsql.ts'
import { SqliteGrammar } from '../../src/db/grammars/sqlite.ts'
import { EmptySqlListError, InvalidIdentifierError, isSql, sql } from '../../src/db/sql.ts'

const sqlite = new SqliteGrammar()
const pgsql = new PgsqlGrammar()
const mysql = new MysqlGrammar()

describe('the sql tag', () => {
    test('binds every interpolated value', () => {
        const id = '1; drop table users; --'
        const compiled = sql`select * from users where id = ${id} and active = ${true}`.compile(sqlite)
        assert.equal(compiled.sql, 'select * from users where id = ? and active = ?')
        assert.deepEqual(compiled.bindings, [id, true])
    })

    test('numbers placeholders per grammar, across nested fragments', () => {
        const filter = sql`status = ${'paid'}`
        const query = sql`select * from orders where user_id = ${7} and ${filter} and total > ${10}`
        assert.equal(query.compile(pgsql).sql, 'select * from orders where user_id = $1 and status = $2 and total > $3')
        assert.deepEqual(query.compile(pgsql).bindings, [7, 'paid', 10])
        assert.equal(query.compile(pgsql, 2).sql, 'select * from orders where user_id = $3 and status = $4 and total > $5')
        assert.equal(query.compile(mysql).sql, 'select * from orders where user_id = ? and status = ? and total > ?')
    })

    test('quotes identifiers with the grammar, escaping quotes inside them', () => {
        assert.equal(
            sql`select ${sql.identifier('posts.title')} from ${sql.identifier('posts')}`.compile(sqlite).sql,
            'select "posts"."title" from "posts"',
        )
        assert.equal(sql`select ${sql.identifier('we"ird')}`.compile(pgsql).sql, 'select "we""ird"')
        assert.equal(sql`select ${sql.identifier('we`ird')}`.compile(mysql).sql, 'select `we``ird`')
        assert.equal(sql`select ${sql.identifier('posts.*')}`.compile(sqlite).sql, 'select "posts".*')
        assert.throws(() => sql.identifier(''), InvalidIdentifierError)
        assert.throws(() => sql.identifier('a\0b'), InvalidIdentifierError)
        assert.throws(() => sql`${sql.identifier('posts.')}`.compile(sqlite), InvalidIdentifierError)
    })

    test('lists values, and refuses an empty list', () => {
        const compiled = sql`select * from posts where id in ${sql.list([1, 2, 3])}`.compile(pgsql)
        assert.equal(compiled.sql, 'select * from posts where id in ($1, $2, $3)')
        assert.deepEqual(compiled.bindings, [1, 2, 3])
        assert.throws(() => sql.list([]), EmptySqlListError)
        assert.throws(() => sql.list([]), /SQL has no empty list/)
    })

    test('joins fragments, and inserts raw literal text', () => {
        const columns = sql.join([sql.identifier('id'), sql.identifier('title')])
        assert.equal(sql`select ${columns} from posts`.compile(sqlite).sql, 'select "id", "title" from posts')
        const conditions = sql.join([sql`a = ${1}`, sql`b = ${2}`], sql` and `)
        assert.equal(conditions.compile(pgsql).sql, 'a = $1 and b = $2')
        assert.equal(sql`select ${sql.raw('now()')}`.compile(sqlite).sql, 'select now()')
        assert.ok(sql.empty.isEmpty)
        assert.equal(sql`select 1`.append(sql` where ${2}`).compile(pgsql).sql, 'select 1 where $1')
        assert.equal(String(sql`select ${1}`), 'select ?')
    })

    test('recognises fragments', () => {
        assert.ok(isSql(sql`select 1`))
        assert.ok(!isSql('select 1'))
        assert.ok(!isSql({ sql: 'select 1' }))
    })
})
