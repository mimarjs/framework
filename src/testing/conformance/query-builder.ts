// The grammar conformance suite: every query builder feature runs against a real database, and its results
// are compared with the same expected values on every database. A grammar passes when the database it writes for
// returns what the others return; where a database cannot do a feature, the grammar refuses it with
// UnsupportedByDatabaseError, and the suite checks that too.
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import {
    type DatabaseConnection,
    DatabaseManager,
    databaseQueryChannel,
    InvalidQueryError,
    MultipleRecordsFoundError,
    type QueryBuilder,
    type QueryEvent,
    QueryError,
    RecordNotFoundError,
    resolveConnection,
    sql,
    UnknownColumnError,
    UnscopedWriteError,
    UnsupportedByDatabaseError,
} from '../../db/index.ts'
import { openScope, type ScopeApplication } from '../../scope/index.ts'
import { TestClock } from '../../time/index.ts'
import { columnTypesFor } from './column-types.ts'
import type { DatabaseConformanceOptions } from './database.ts'

const instant = (text: string) => Temporal.Instant.from(text)

/** The clock stands at 22:30 UTC on 15 March 2026, which is 01:30 on the 16th in the application's zone. */
const frozenAt = instant('2026-03-15T22:30:00Z')
const timeZone = 'Asia/Riyadh'

const users = [
    {
        id: 1,
        name: 'Ada',
        email: 'ada@example.com',
        active: true,
        born: Temporal.PlainDate.from('1990-12-10'),
        created_at: instant('2026-01-05T09:00:00Z'),
        profile: { theme: 'dark', languages: ['en', 'fr'] },
    },
    {
        id: 2,
        name: 'Grace',
        email: 'grace@example.com',
        active: true,
        born: Temporal.PlainDate.from('1985-06-01'),
        created_at: instant('2026-02-10T15:30:00Z'),
        profile: { theme: 'light', languages: ['en'] },
    },
    {
        id: 3,
        name: 'linus',
        email: 'linus@example.com',
        active: false,
        born: null,
        created_at: instant('2026-03-15T22:00:00Z'),
        profile: { theme: 'dark', languages: [] },
    },
    {
        id: 4,
        name: 'Barbara',
        email: 'barbara@example.com',
        active: false,
        born: Temporal.PlainDate.from('1975-03-15'),
        created_at: null,
        profile: null,
    },
]

const posts = [
    {
        id: 1,
        user_id: 1,
        title: 'Hello world',
        body: 'A first post about the database layer',
        votes: 10,
        published_at: instant('2026-03-01T08:00:00Z'),
        tags: ['intro', 'news'],
    },
    {
        id: 2,
        user_id: 1,
        title: 'Query builders',
        body: 'Writing a query builder for a framework',
        votes: 25,
        published_at: instant('2026-03-15T20:00:00Z'),
        tags: ['code'],
    },
    {
        id: 3,
        user_id: 2,
        title: 'Compilers',
        body: 'How compilers work',
        votes: 25,
        published_at: instant('2026-04-01T00:00:00Z'),
        tags: ['code', 'news'],
    },
    { id: 4, user_id: 2, title: 'Draft', body: null, votes: 0, published_at: null, tags: [] },
    {
        id: 5,
        user_id: 3,
        title: 'Kernels',
        body: 'Notes on kernels and the database',
        votes: 7,
        published_at: instant('2026-03-15T22:00:00Z'),
        tags: null,
    },
]

const comments = [
    { id: 1, post_id: 1, body: 'Nice' },
    { id: 2, post_id: 1, body: 'Agreed' },
    { id: 3, post_id: 2, body: 'Useful' },
]

/** Values that would break a statement if they were ever written into its text. */
const hostile = `x'); drop table qb_posts; -- " \` $1 ? :name %_ *?[`
const hostileColumn = 'name"; drop table qb_posts; --'

class Rollback extends Error {}

function withoutId<R extends { id: number }>(row: R): Omit<R, 'id'> {
    const { id: _id, ...rest } = row
    return rest
}

const numbers = (values: readonly unknown[]) => values.map((value) => Number(value))
const sorted = (values: readonly unknown[]) => numbers(values).sort((a, b) => a - b)

/** Runs the grammar conformance suite on one database: `testQueryBuilder('pgsql', { connection: { url } })`. */
export function testQueryBuilder(name: string, options: DatabaseConformanceOptions): void {
    describe(`query builder: ${name}`, () => {
        let basePath = ''
        let manager: DatabaseManager
        let connection: DatabaseConnection
        const reported: unknown[] = []
        const clock = new TestClock()
        clock.freeze(frozenAt)

        const app: ScopeApplication = {
            environment: 'testing',
            clock,
            timeZone,
            resolve: <T>(key: unknown) => {
                if (key === DatabaseManager) return manager as T
                throw new Error('The query builder conformance suite resolves only the database manager.')
            },
            report: (error) => void reported.push(error),
        }

        const unit = async <T>(work: () => Promise<T>): Promise<T> => {
            const handle = openScope(app, 'test')
            try {
                return await handle.run(work)
            } finally {
                await handle.finish()
            }
        }

        /** Runs `work` in a transaction that is rolled back, so the tables keep their rows. Inside a unit of work. */
        const rolledBackHere = async (work: () => Promise<void>) => {
            await connection
                .transaction(async () => {
                    await work()
                    throw new Rollback()
                })
                .catch((error: unknown) => {
                    if (!(error instanceof Rollback)) throw error
                })
        }

        /** A unit of work whose writes are rolled back. */
        const rolledBack = (work: () => Promise<void>) => unit(() => rolledBackHere(work))

        const table = (name: string) => connection.table(name)
        const ids = async (query: QueryBuilder) => numbers(await query.pluck('id'))
        const grammar = () => connection.grammar.name
        const mysqlFamily = () => grammar() === 'mysql' || grammar() === 'mariadb'

        const drop = async () => {
            for (const name of ['qb_comments', 'qb_posts', 'qb_users'])
                await connection.run(sql`drop table if exists ${sql.identifier(name)}`)
        }

        before(async () => {
            basePath = await mkdtemp(join(tmpdir(), 'mimar-query-builder-'))
            const resolved = resolveConnection('conformance', options.connection, basePath)
            manager = new DatabaseManager({
                config: { default: 'conformance', connections: { conformance: options.connection } },
                basePath,
                ...(options.driver ? { drivers: new Map([[resolved.driver, options.driver]]) } : {}),
            })
            connection = manager.connection()
            const type = columnTypesFor(grammar())
            const search = mysqlFamily() ? sql.raw(', fulltext key qb_posts_search (title, body)') : sql.empty
            await unit(async () => {
                await drop()
                await connection.run(sql`create table qb_users (
                    id ${sql.raw(type.id)}, name ${sql.raw(type.text)} not null, email ${sql.raw(type.text)} not null unique,
                    active ${sql.raw(type.boolean)} not null, born ${sql.raw(type.date)} null, created_at ${sql.raw(type.instant)} null,
                    profile ${sql.raw(type.json)} null)`)
                await connection.run(sql`create table qb_posts (
                    id ${sql.raw(type.id)}, user_id ${sql.raw(type.reference)} not null, title ${sql.raw(type.text)} not null,
                    body ${sql.raw(type.text)} null, votes integer not null default 0, published_at ${sql.raw(type.instant)} null,
                    tags ${sql.raw(type.json)} null, foreign key (user_id) references qb_users (id)${search})`)
                await connection.run(sql`create table qb_comments (
                    id ${sql.raw(type.id)}, post_id ${sql.raw(type.reference)} not null, body ${sql.raw(type.text)} not null,
                    foreign key (post_id) references qb_posts (id))`)
                // Without the ids, which the database generates in order: PostgreSQL's sequences would not see given ones.
                await table('qb_users').insert(users.map(withoutId))
                await table('qb_posts').insert(posts.map(withoutId))
                await table('qb_comments').insert(comments.map(withoutId))
            })
        })

        after(async () => {
            await unit(drop).catch(() => {})
            await manager.close()
            await rm(basePath, { recursive: true, force: true })
            assert.deepEqual(reported, [], 'nothing was reported')
        })

        // ── selecting ────────────────────────────────────────────────────────────────────────────────────────────────

        test('select, addSelect, selectRaw and distinct', () =>
            unit(async () => {
                assert.deepEqual(await table('qb_posts').select('id', 'title as heading').where('id', 1).first(), {
                    id: 1,
                    heading: 'Hello world',
                })
                const row = await table('qb_posts')
                    .select('id')
                    .addSelect('votes')
                    .selectRaw(sql`votes * ${2} as doubled`)
                    .where('id', 2)
                    .first()
                assert.deepEqual({ ...row, doubled: Number(row?.doubled) }, { id: 2, votes: 25, doubled: 50 })
                assert.deepEqual(sorted(await table('qb_posts').pluck('user_id')), [1, 1, 2, 2, 3])
                assert.deepEqual(sorted(await table('qb_posts').distinct().pluck('user_id')), [1, 2, 3])
                assert.deepEqual(sorted(await table('qb_posts').select('user_id').distinct().pluck('user_id')), [1, 2, 3])
                assert.deepEqual(await table('qb_posts').where('id', 99).get(), [])
            }))

        // ── conditions ───────────────────────────────────────────────────────────────────────────────────────────────

        test('where with each operator, and null', () =>
            unit(async () => {
                const votes = (operator: '=' | '!=' | '<' | '<=' | '>' | '>=', value: number) =>
                    ids(table('qb_posts').where('votes', operator, value).orderBy('id'))
                assert.deepEqual(await votes('=', 25), [2, 3])
                assert.deepEqual(await votes('!=', 25), [1, 4, 5])
                assert.deepEqual(await votes('<', 10), [4, 5])
                assert.deepEqual(await votes('<=', 10), [1, 4, 5])
                assert.deepEqual(await votes('>', 10), [2, 3])
                assert.deepEqual(await votes('>=', 10), [1, 2, 3])
                assert.deepEqual(await ids(table('qb_posts').where('title', 'Draft')), [4])
                assert.deepEqual(await ids(table('qb_posts').where('body', null)), [4])
                assert.deepEqual(await ids(table('qb_posts').where('body', '!=', null).orderBy('id')), [1, 2, 3, 5])
                assert.deepEqual(await ids(table('qb_users').where('active', true).orderBy('id')), [1, 2])
                assert.deepEqual(
                    await ids(table('qb_users').where('born', '<', Temporal.PlainDate.from('1986-01-01')).orderBy('id')),
                    [2, 4],
                )
            }))

        test('like, not like and ilike', () =>
            unit(async () => {
                assert.deepEqual(await ids(table('qb_posts').where('title', 'like', '%ers').orderBy('id')), [2, 3])
                assert.deepEqual(await ids(table('qb_posts').where('title', 'not like', '%ers').orderBy('id')), [1, 4, 5])
                assert.deepEqual(await ids(table('qb_users').where('name', 'ilike', 'LINUS')), [3])
                assert.deepEqual(await ids(table('qb_users').where('name', 'ilike', 'a%').orderBy('id')), [1])
            }))

        test('groups, or and not', () =>
            unit(async () => {
                const grouped = table('qb_posts')
                    .where('user_id', 1)
                    .where((query) => query.where('votes', 10).orWhere('votes', 7))
                assert.deepEqual(await ids(grouped), [1])
                assert.deepEqual(await ids(table('qb_posts').where('votes', 10).orWhere('votes', 7).orderBy('id')), [1, 5])
                assert.deepEqual(await ids(table('qb_posts').whereNot('votes', 25).orderBy('id')), [1, 4, 5])
                assert.deepEqual(
                    await ids(
                        table('qb_posts')
                            .whereNot((query) => query.where('votes', 25).orWhere('votes', 0))
                            .orderBy('id'),
                    ),
                    [1, 5],
                )
                assert.deepEqual(await ids(table('qb_posts').where('id', 1).orWhereNot('votes', '>', 0).orderBy('id')), [1, 4])
                assert.equal(
                    await table('qb_posts')
                        .where((query) => query)
                        .count(),
                    5,
                )
            }))

        test('in, null, between and column comparisons', () =>
            unit(async () => {
                assert.deepEqual(await ids(table('qb_posts').whereIn('id', [2, 4, 99]).orderBy('id')), [2, 4])
                assert.deepEqual(await ids(table('qb_posts').whereIn('id', [])), [])
                assert.deepEqual(await ids(table('qb_posts').whereNotIn('id', [1, 2]).orderBy('id')), [3, 4, 5])
                assert.deepEqual(await ids(table('qb_posts').whereNotIn('id', []).orderBy('id')), [1, 2, 3, 4, 5])
                assert.deepEqual(await ids(table('qb_posts').where('id', 1).orWhereIn('id', [5]).orderBy('id')), [1, 5])
                const active = table('qb_users').select('id').where('active', true)
                assert.deepEqual(await ids(table('qb_posts').whereIn('user_id', active).orderBy('id')), [1, 2, 3, 4])
                assert.deepEqual(await ids(table('qb_posts').whereNotIn('user_id', active)), [5])
                assert.deepEqual(await ids(table('qb_posts').whereNull('published_at')), [4])
                assert.deepEqual(await ids(table('qb_posts').whereNotNull('published_at').orderBy('id')), [1, 2, 3, 5])
                assert.deepEqual(await ids(table('qb_posts').where('id', 1).orWhereNull('body').orderBy('id')), [1, 4])
                assert.deepEqual(await ids(table('qb_posts').whereBetween('votes', [7, 10]).orderBy('id')), [1, 5])
                assert.deepEqual(await ids(table('qb_posts').whereNotBetween('votes', [7, 10]).orderBy('id')), [2, 3, 4])
                assert.deepEqual(await ids(table('qb_posts').whereColumn('id', 'user_id').orderBy('id')), [1])
                assert.deepEqual(await ids(table('qb_posts').whereColumn('votes', '>', 'user_id').orderBy('id')), [1, 2, 3, 5])
            }))

        test('date parts, past, future and today', () =>
            unit(async () => {
                assert.deepEqual(await ids(table('qb_posts').whereDate('published_at', '2026-03-15').orderBy('id')), [2, 5])
                assert.deepEqual(await ids(table('qb_posts').whereDate('published_at', '>', Temporal.PlainDate.from('2026-03-15'))), [3])
                assert.deepEqual(await ids(table('qb_posts').whereYear('published_at', 2026).orderBy('id')), [1, 2, 3, 5])
                assert.deepEqual(await ids(table('qb_posts').whereMonth('published_at', 3).orderBy('id')), [1, 2, 5])
                assert.deepEqual(await ids(table('qb_posts').whereDay('published_at', 1).orderBy('id')), [1, 3])
                assert.deepEqual(await ids(table('qb_posts').whereTime('published_at', '20:00:00')), [2])
                assert.deepEqual(await ids(table('qb_users').whereMonth('born', '>=', 6).orderBy('id')), [1, 2])
                assert.deepEqual(await ids(table('qb_posts').wherePast('published_at').orderBy('id')), [1, 2, 5])
                assert.deepEqual(await ids(table('qb_posts').whereFuture('published_at')), [3])
                // Today in Riyadh started at 21:00 UTC on the 15th.
                assert.deepEqual(await ids(table('qb_posts').whereToday('published_at')), [5])
            }))

        test('whereLike, case-insensitive by default and case-sensitive when asked', () =>
            unit(async () => {
                assert.deepEqual(await ids(table('qb_users').whereLike('name', 'L%')), [3])
                assert.deepEqual(await ids(table('qb_users').whereLike('name', 'L%', { caseSensitive: true })), [])
                assert.deepEqual(await ids(table('qb_users').whereLike('name', 'l_nus', { caseSensitive: true })), [3])
                assert.deepEqual(await ids(table('qb_users').whereNotLike('name', '%a%').orderBy('id')), [3])
                assert.deepEqual(await ids(table('qb_users').whereLike('name', 'ada').orWhereLike('name', 'GRACE').orderBy('id')), [1, 2])
            }))

        test('full-text search, where the database has it', () =>
            unit(async () => {
                if (grammar() === 'sqlite') {
                    assert.throws(() => table('qb_posts').whereFullText(['title', 'body'], 'database').toSql(), UnsupportedByDatabaseError)
                    return
                }
                assert.deepEqual(await ids(table('qb_posts').whereFullText(['title', 'body'], 'database').orderBy('id')), [1, 5])
                assert.deepEqual(
                    await ids(table('qb_posts').whereFullText(['title', 'body'], 'database -kernels', { mode: 'boolean' })),
                    [1],
                )
            }))

        test('JSON containment and length, with paths', () =>
            unit(async () => {
                assert.deepEqual(await ids(table('qb_users').whereJsonContains('profile->languages', 'en').orderBy('id')), [1, 2])
                assert.deepEqual(await ids(table('qb_users').whereJsonContains('profile->theme', 'dark').orderBy('id')), [1, 3])
                assert.deepEqual(await ids(table('qb_users').whereJsonContains('profile->languages[1]', 'fr')), [1])
                assert.deepEqual(await ids(table('qb_posts').whereJsonContains('tags', 'news').orderBy('id')), [1, 3])
                assert.deepEqual(await ids(table('qb_posts').whereJsonContains('tags', ['news', 'code'])), [3])
                assert.deepEqual(await ids(table('qb_posts').whereJsonDoesntContain('tags', 'news').orderBy('id')), [2, 4, 5])
                assert.deepEqual(
                    await ids(table('qb_posts').whereJsonContains('tags', 'intro').orWhereJsonContains('tags', 'code').orderBy('id')),
                    [1, 2, 3],
                )
                assert.deepEqual(await ids(table('qb_users').whereJsonLength('profile->languages', 2)), [1])
                assert.deepEqual(await ids(table('qb_users').whereJsonLength('profile->languages', '>', 0).orderBy('id')), [1, 2])
                assert.deepEqual(await ids(table('qb_posts').whereJsonLength('tags', 0)), [4])
                if (grammar() === 'sqlite') {
                    assert.throws(
                        () => table('qb_users').whereJsonContains('profile', { theme: 'dark' }).toSql(),
                        UnsupportedByDatabaseError,
                    )
                } else {
                    assert.deepEqual(await ids(table('qb_users').whereJsonContains('profile', { theme: 'dark' }).orderBy('id')), [1, 3])
                }
            }))

        test('exists, raw conditions', () =>
            unit(async () => {
                const commented = table('qb_comments').whereColumn('qb_comments.post_id', 'qb_posts.id')
                assert.deepEqual(await ids(table('qb_posts').whereExists(commented).orderBy('id')), [1, 2])
                assert.deepEqual(await ids(table('qb_posts').whereNotExists(commented).orderBy('id')), [3, 4, 5])
                assert.deepEqual(await ids(table('qb_posts').where('id', 5).orWhereExists(commented).orderBy('id')), [1, 2, 5])
                assert.deepEqual(await ids(table('qb_posts').whereRaw(sql`votes > ${8} or user_id = ${3}`).orderBy('id')), [1, 2, 3, 5])
                // The raw condition stays in parentheses, so the `or` inside it does not escape.
                assert.deepEqual(await ids(table('qb_posts').where('user_id', 2).whereRaw(sql`votes = ${0} or votes = ${10}`)), [4])
            }))

        // ── joins, groups, orders ────────────────────────────────────────────────────────────────────────────────────

        test('joins', () =>
            unit(async () => {
                const authors = await table('qb_posts')
                    .join('qb_users', 'qb_users.id', 'qb_posts.user_id')
                    .select('qb_posts.id', 'qb_users.name')
                    .orderBy('qb_posts.id')
                    .get()
                assert.deepEqual(
                    authors.map((row) => [Number(row.id), row.name]),
                    [
                        [1, 'Ada'],
                        [2, 'Ada'],
                        [3, 'Grace'],
                        [4, 'Grace'],
                        [5, 'linus'],
                    ],
                )
                const uncommented = table('qb_posts')
                    .leftJoin('qb_comments', 'qb_comments.post_id', '=', 'qb_posts.id')
                    .whereNull('qb_comments.id')
                    .orderBy('qb_posts.id')
                assert.deepEqual(numbers(await uncommented.pluck('qb_posts.id')), [3, 4, 5])
                const byActive = table('qb_posts')
                    .join('qb_users as u', (join) => join.on('u.id', '=', 'qb_posts.user_id').where('u.active', true))
                    .orderBy('qb_posts.id')
                assert.deepEqual(numbers(await byActive.pluck('qb_posts.id')), [1, 2, 3, 4])
                assert.equal(await table('qb_posts').crossJoin('qb_users').count(), 20)
                const counts = table('qb_comments').select('post_id').selectRaw(sql`count(*) as total`).groupBy('post_id')
                const joined = await table('qb_posts')
                    .joinSub(counts, 'c', 'c.post_id', 'qb_posts.id')
                    .select('qb_posts.id', 'c.total')
                    .orderBy('qb_posts.id')
                    .get()
                assert.deepEqual(
                    joined.map((row) => [Number(row.id), Number(row.total)]),
                    [
                        [1, 2],
                        [2, 1],
                    ],
                )
                const left = await table('qb_posts').leftJoinSub(counts, 'c', 'c.post_id', 'qb_posts.id').whereNull('c.total').count()
                assert.equal(left, 3)
            }))

        test('groups and having', () =>
            unit(async () => {
                const perUser = await table('qb_posts')
                    .select('user_id')
                    .selectRaw(sql`count(*) as total`)
                    .groupBy('user_id')
                    .havingRaw(sql`count(*) > ${1}`)
                    .orderBy('user_id')
                    .get()
                assert.deepEqual(
                    perUser.map((row) => [Number(row.user_id), Number(row.total)]),
                    [
                        [1, 2],
                        [2, 2],
                    ],
                )
                assert.deepEqual(
                    sorted(await table('qb_posts').select('user_id').groupBy('user_id').having('user_id', '>', 1).pluck('user_id')),
                    [2, 3],
                )
                assert.deepEqual(
                    sorted(
                        await table('qb_posts')
                            .select('user_id')
                            .groupBy('user_id')
                            .having('user_id', 1)
                            .orHaving('user_id', 3)
                            .pluck('user_id'),
                    ),
                    [1, 3],
                )
                assert.equal(await table('qb_posts').groupBy('user_id').count(), 3)
                await assert.rejects(table('qb_posts').groupBy('user_id').sum('votes'), InvalidQueryError)
            }))

        test('orders, limits and pages', () =>
            unit(async () => {
                assert.deepEqual(await ids(table('qb_posts').orderBy('votes', 'desc').orderBy('id')), [2, 3, 1, 5, 4])
                assert.deepEqual(await ids(table('qb_posts').orderByDesc('votes').orderByDesc('id')), [3, 2, 1, 5, 4])
                assert.deepEqual(await ids(table('qb_posts').whereNotNull('published_at').latest('published_at')), [3, 5, 2, 1])
                assert.deepEqual(await ids(table('qb_users').whereNotNull('created_at').oldest()), [1, 2, 3])
                assert.deepEqual(await ids(table('qb_posts').orderBy('title').reorder('id', 'desc')), [5, 4, 3, 2, 1])
                assert.deepEqual(await ids(table('qb_posts').orderByRaw(sql`votes * ${-1}`).orderBy('id')), [2, 3, 1, 5, 4])
                assert.deepEqual(sorted(await table('qb_posts').inRandomOrder().pluck('id')), [1, 2, 3, 4, 5])
                assert.deepEqual(await ids(table('qb_posts').orderBy('id').limit(2)), [1, 2])
                assert.deepEqual(await ids(table('qb_posts').orderBy('id').limit(2).offset(1)), [2, 3])
                assert.deepEqual(await ids(table('qb_posts').orderBy('id').offset(3)), [4, 5])
                assert.deepEqual(await ids(table('qb_posts').orderBy('id').forPage(2, 2)), [3, 4])
                assert.deepEqual(await ids(table('qb_posts').orderBy('id').limit(0)), [])
            }))

        test('locks, inside a transaction', () =>
            unit(() =>
                connection.transaction(async () => {
                    const post = table('qb_posts').where('id', 1)
                    assert.equal((await post.lockForUpdate().first())?.id, 1)
                    assert.equal((await post.sharedLock().first())?.id, 1)
                    assert.equal((await post.lockForUpdate().skipLocked().first())?.id, 1)
                    assert.equal((await post.lockForUpdate().noWait().first())?.id, 1)
                }),
            ))

        test('when, scope and union', () =>
            unit(async () => {
                const named = (name: string) =>
                    table('qb_users')
                        .when(name, (query, value) => query.where('name', value))
                        .orderBy('id')
                assert.deepEqual(await ids(named('Ada')), [1])
                assert.deepEqual(await ids(named('')), [1, 2, 3, 4])
                assert.deepEqual(
                    await ids(
                        table('qb_users').when(
                            false,
                            (query) => query.where('id', 1),
                            (query) => query.where('id', 2),
                        ),
                    ),
                    [2],
                )
                const byAuthor = (query: QueryBuilder, user: number) => query.where('user_id', user)
                assert.deepEqual(await ids(table('qb_posts').scope(byAuthor, 2).orderBy('id')), [3, 4])
                const first = table('qb_posts').select('id', 'user_id').where('id', 1)
                const second = table('qb_posts').select('id', 'user_id').where('id', 2)
                assert.deepEqual(await ids(first.union(second).orderByDesc('id')), [2, 1])
                assert.deepEqual(await ids(first.union(second).orderBy('id').limit(1)), [1])
                assert.equal(await first.union(first).count(), 1)
                assert.equal(await first.unionAll(first).count(), 2)
                assert.deepEqual(
                    numbers(
                        await table('qb_posts')
                            .select('user_id')
                            .where('id', 1)
                            .union(table('qb_posts').select('user_id').where('id', 2))
                            .pluck('user_id'),
                    ),
                    [1],
                )
                assert.equal(await first.union(second).orderByDesc('id').value('id'), 2)
            }))

        // ── reading ──────────────────────────────────────────────────────────────────────────────────────────────────

        test('first, firstOrFail, sole, find, value, pluck', () =>
            unit(async () => {
                assert.equal(await table('qb_posts').where('id', 99).first(), null)
                assert.equal((await table('qb_posts').orderBy('id').first())?.id, 1)
                await assert.rejects(table('qb_posts').where('id', 99).firstOrFail(), (error: unknown) => {
                    assert.ok(error instanceof RecordNotFoundError)
                    assert.equal(error.status, 404)
                    assert.equal(error.table, 'qb_posts')
                    return true
                })
                assert.equal((await table('qb_posts').where('title', 'Draft').sole()).id, 4)
                await assert.rejects(table('qb_posts').where('votes', 25).sole(), MultipleRecordsFoundError)
                await assert.rejects(table('qb_posts').where('votes', 99).sole(), RecordNotFoundError)
                assert.equal((await table('qb_posts').find(2))?.title, 'Query builders')
                assert.equal(await table('qb_posts').find(99), null)
                assert.equal(await table('qb_posts').where('id', 3).value('title'), 'Compilers')
                assert.equal(await table('qb_posts').where('id', 99).value('title'), null)
                assert.deepEqual(await table('qb_posts').where('user_id', 1).orderBy('id').pluck('title'), [
                    'Hello world',
                    'Query builders',
                ])
                assert.deepEqual(await table('qb_posts').where('user_id', 1).orderBy('id').pluck('title as heading'), [
                    'Hello world',
                    'Query builders',
                ])
            }))

        test('values are read with their column types', () =>
            unit(async () => {
                const user = await table('qb_users').where('id', 1).first()
                assert.ok(user?.created_at instanceof Temporal.Instant)
                assert.ok(user.created_at.equals(instant('2026-01-05T09:00:00Z')))
                assert.ok(user.born instanceof Temporal.PlainDate)
                assert.equal(user.born.toString(), '1990-12-10')
                assert.deepEqual(user.profile, { theme: 'dark', languages: ['en', 'fr'] })
                assert.equal(Boolean(user.active), true)
            }))

        test('a value of one type never changes how later values of another type compare', async () => {
            // One connection in the pool, so that each unit of work below, like each request, runs on the connection
            // the earlier ones used, with the statements they prepared on it.
            const resolved = resolveConnection('conformance', options.connection, basePath)
            const single = new DatabaseManager({
                config: { default: 'conformance', connections: { conformance: { ...options.connection, poolMax: 1 } } },
                basePath,
                ...(options.driver ? { drivers: new Map([[resolved.driver, options.driver]]) } : {}),
            })
            const byEmail = (email: unknown) => single.connection().table('qb_users').select('id').where('email', email)
            const found = (email: unknown) => unit(async () => numbers((await byEmail(email).get()).map((row) => row.id)))
            const streamed = (email: unknown) =>
                unit(async () => {
                    const ids: number[] = []
                    for await (const row of byEmail(email).cursor()) ids.push(Number(row.id))
                    return ids
                })
            try {
                assert.deepEqual(await found('wrong'), [])
                // MySQL compares a number with text as numbers (each email here reads as 0), so these answers differ by
                // database; what matters is the strings after them.
                await found(0)
                assert.deepEqual(await found('wrong'), [])
                assert.deepEqual(await found('anything-at-all'), [])
                await streamed(0)
                assert.deepEqual(await streamed('wrong'), [])
                assert.deepEqual(await found('ada@example.com'), [1])
            } finally {
                await single.close()
            }
        })

        test('count, exists and aggregates', () =>
            unit(async () => {
                assert.equal(await table('qb_posts').count(), 5)
                assert.equal(await table('qb_posts').count('body'), 4)
                assert.equal(await table('qb_posts').where('votes', 25).count(), 2)
                assert.equal(await table('qb_posts').select('votes').distinct().count(), 4)
                assert.equal(await table('qb_posts').distinct().count('votes'), 4)
                assert.equal(await table('qb_posts').orderBy('id').limit(2).count(), 2)
                assert.equal(await table('qb_posts').orderBy('id').limit(2).sum('votes'), 35)
                assert.equal(await table('qb_posts').exists(), true)
                assert.equal(await table('qb_posts').where('id', 99).exists(), false)
                assert.equal(await table('qb_posts').where('id', 99).doesntExist(), true)
                assert.equal(await table('qb_posts').sum('votes'), 67)
                assert.equal(await table('qb_posts').where('id', 99).sum('votes'), 0)
                assert.equal(await table('qb_posts').avg('votes'), 13.4)
                assert.equal(await table('qb_posts').where('id', 99).avg('votes'), null)
                assert.equal(await table('qb_posts').min('votes'), 0)
                assert.equal(await table('qb_posts').max('votes'), 25)
                assert.equal(await table('qb_posts').max('title'), 'Query builders')
                assert.equal(await table('qb_posts').where('id', 99).min('votes'), null)
                const earliest = await table('qb_posts').min<Temporal.Instant>('published_at')
                assert.ok(earliest instanceof Temporal.Instant)
                assert.ok(earliest.equals(instant('2026-03-01T08:00:00Z')))
                const latest = await table('qb_posts').max<Temporal.Instant>('published_at')
                assert.ok(latest?.equals(instant('2026-04-01T00:00:00Z')))
            }))

        test('chunk, chunkById, lazyById and cursor', () =>
            unit(async () => {
                const pages: number[][] = []
                assert.equal(
                    await table('qb_posts')
                        .orderBy('id')
                        .chunk(2, (rows) => void pages.push(numbers(rows.map((row) => row.id)))),
                    true,
                )
                assert.deepEqual(pages, [[1, 2], [3, 4], [5]])
                let calls = 0
                assert.equal(
                    await table('qb_posts')
                        .orderBy('id')
                        .chunk(2, () => {
                            calls++
                            return false
                        }),
                    false,
                )
                assert.equal(calls, 1)
                await assert.rejects(
                    table('qb_posts').chunk(2, () => {}),
                    InvalidQueryError,
                )
                const byId: number[][] = []
                await table('qb_posts').chunkById(2, (rows) => void byId.push(numbers(rows.map((row) => row.id))))
                assert.deepEqual(byId, [[1, 2], [3, 4], [5]])
                // The query's own `or` stays in parentheses: the page condition applies to both sides.
                const grouped: number[][] = []
                await table('qb_posts')
                    .where('votes', 25)
                    .orWhere('votes', 10)
                    .chunkById(2, (rows) => void grouped.push(numbers(rows.map((row) => row.id))))
                assert.deepEqual(grouped, [[1, 2], [3]])
                const lazy: number[] = []
                for await (const row of table('qb_posts').lazyById(2)) lazy.push(Number(row.id))
                assert.deepEqual(lazy, [1, 2, 3, 4, 5])
                const streamed: number[] = []
                for await (const row of table('qb_posts').orderBy('id').cursor()) streamed.push(Number(row.id))
                assert.deepEqual(streamed, [1, 2, 3, 4, 5])
            }))

        // ── writing ──────────────────────────────────────────────────────────────────────────────────────────────────

        test('insert, insertGetId and insertOrIgnore', () =>
            rolledBack(async () => {
                assert.equal(await table('qb_comments').insert({ post_id: 3, body: 'First' }), 1)
                assert.equal(
                    await table('qb_comments').insert([
                        { post_id: 3, body: 'Second' },
                        { body: 'Third', post_id: 3 },
                    ]),
                    2,
                )
                assert.deepEqual(await table('qb_comments').where('post_id', 3).orderBy('id').pluck('body'), ['First', 'Second', 'Third'])
                assert.equal(await table('qb_comments').insert([]), 0)
                await assert.rejects(table('qb_comments').insert([{ post_id: 3, body: 'a' }, { post_id: 3 }]), InvalidQueryError)
                const id = await table('qb_comments').insertGetId({ post_id: 4, body: 'Generated' })
                assert.equal(typeof id, 'number')
                assert.equal((await table('qb_comments').find(id))?.body, 'Generated')
                const inserted = await table('qb_users').insertOrIgnore([
                    { name: 'Again', email: 'ada@example.com', active: true },
                    { name: 'Margaret', email: 'margaret@example.com', active: true },
                ])
                assert.equal(inserted, 1)
                assert.equal(await table('qb_users').where('email', 'ada@example.com').value('name'), 'Ada')
                assert.equal(await table('qb_users').where('email', 'margaret@example.com').count(), 1)
            }))

        test('upsert', () =>
            rolledBack(async () => {
                await table('qb_users').upsert(
                    [
                        { name: 'Ada Lovelace', email: 'ada@example.com', active: false },
                        { name: 'Hedy', email: 'hedy@example.com', active: true },
                    ],
                    'email',
                )
                const ada = await table('qb_users').where('email', 'ada@example.com').first()
                assert.equal(ada?.name, 'Ada Lovelace')
                assert.equal(Boolean(ada?.active), false)
                assert.equal(await table('qb_users').where('email', 'hedy@example.com').value('name'), 'Hedy')
                await table('qb_users').upsert({ name: 'Grace H', email: 'grace@example.com', active: false }, ['email'], ['name'])
                const grace = await table('qb_users').where('email', 'grace@example.com').first()
                assert.equal(grace?.name, 'Grace H')
                assert.equal(Boolean(grace?.active), true)
                await table('qb_users').upsert({ name: 'ignored', email: 'linus@example.com', active: true }, 'email', { name: 'Linus' })
                assert.equal(await table('qb_users').where('email', 'linus@example.com').value('name'), 'Linus')
                await table('qb_users').upsert({ name: 'Ignored', email: 'linus@example.com', active: true }, 'email', [])
                assert.equal(await table('qb_users').where('email', 'linus@example.com').value('name'), 'Linus')
            }))

        test('update, increment and decrement', () =>
            rolledBack(async () => {
                assert.equal(await table('qb_posts').where('user_id', 1).update({ body: 'Edited' }), 2)
                assert.deepEqual(await table('qb_posts').where('body', 'Edited').orderBy('id').pluck('id'), [1, 2])
                assert.equal(
                    await table('qb_posts')
                        .where('id', 3)
                        .update({ published_at: null, votes: sql`votes + ${5}` }),
                    1,
                )
                const third = await table('qb_posts').where('id', 3).first()
                assert.equal(third?.published_at, null)
                assert.equal(third?.votes, 30)
                assert.equal(await table('qb_posts').where('id', 1).increment('votes'), 1)
                assert.equal(await table('qb_posts').where('id', 1).increment('votes', 4, { title: 'Bumped' }), 1)
                assert.equal(await table('qb_posts').where('id', 1).decrement('votes', 2), 1)
                const first = await table('qb_posts').where('id', 1).first()
                assert.equal(first?.votes, 13)
                assert.equal(first?.title, 'Bumped')
            }))

        test('update and delete with joins, orders and limits', () =>
            rolledBack(async () => {
                const inactive = table('qb_posts').join('qb_users', 'qb_users.id', 'qb_posts.user_id').where('qb_users.active', false)
                assert.equal(await inactive.update({ 'qb_posts.votes': 100 }), 1)
                assert.equal(await table('qb_posts').where('id', 5).value('votes'), 100)
                assert.equal(await table('qb_posts').all().orderByDesc('votes').orderBy('id').limit(2).update({ body: 'Top' }), 2)
                assert.deepEqual(await table('qb_posts').where('body', 'Top').orderBy('id').pluck('id'), [2, 5])
                const byAda = table('qb_comments').join('qb_posts', 'qb_posts.id', 'qb_comments.post_id').where('qb_posts.id', 1)
                assert.equal(await byAda.delete(), 2)
                assert.deepEqual(await table('qb_comments').pluck('id'), [3])
                await table('qb_comments').insert([
                    { post_id: 2, body: 'More' },
                    { post_id: 2, body: 'Even more' },
                ])
                assert.equal(await table('qb_comments').all().orderBy('id').limit(1).delete(), 1)
                assert.deepEqual(await table('qb_comments').orderBy('id').pluck('body'), ['More', 'Even more'])
                if (mysqlFamily()) {
                    await assert.rejects(
                        inactive.orderBy('qb_posts.id').limit(1).update({ 'qb_posts.votes': 1 }),
                        UnsupportedByDatabaseError,
                    )
                    await assert.rejects(table('qb_comments').all().offset(1).delete(), UnsupportedByDatabaseError)
                }
            }))

        test('delete, and writes without a where clause', () =>
            rolledBack(async () => {
                await assert.rejects(table('qb_comments').update({ body: 'x' }), UnscopedWriteError)
                await assert.rejects(table('qb_comments').delete(), UnscopedWriteError)
                await assert.rejects(table('qb_posts').increment('votes'), UnscopedWriteError)
                await assert.rejects(table('qb_posts').orderBy('id').limit(1).delete(), UnscopedWriteError)
                assert.equal(await table('qb_comments').where('id', 3).delete(), 1)
                assert.equal(await table('qb_comments').all().update({ body: 'Same' }), 2)
                assert.equal(await table('qb_comments').all().delete(), 2)
                assert.equal(await table('qb_comments').count(), 0)
            }))

        test('chunkById sees every row while the callback deletes them', () =>
            rolledBack(async () => {
                const seen: number[] = []
                await table('qb_comments').chunkById(1, async (rows) => {
                    seen.push(...numbers(rows.map((row) => row.id)))
                    await table('qb_comments')
                        .whereIn(
                            'id',
                            rows.map((row) => row.id),
                        )
                        .delete()
                })
                assert.deepEqual(seen, [1, 2, 3])
            }))

        // ── errors and safety ────────────────────────────────────────────────────────────────────────────────────────

        test('an unknown column is an UnknownColumnError listing the columns there are', () =>
            unit(async () => {
                await assert.rejects(table('qb_posts').where('nope', 1).get(), (error: unknown) => {
                    assert.ok(error instanceof UnknownColumnError, String(error))
                    assert.equal(error.column, 'nope')
                    assert.deepEqual(error.tables.qb_posts, ['id', 'user_id', 'title', 'body', 'votes', 'published_at', 'tags'])
                    assert.match(error.message, /"qb_posts" has: id, user_id, title/)
                    assert.ok(error.cause instanceof QueryError)
                    return true
                })
                await assert.rejects(
                    table('qb_posts').join('qb_users', 'qb_users.id', 'qb_posts.user_id').select('qb_users.nope').get(),
                    (error: unknown) => {
                        assert.ok(error instanceof UnknownColumnError)
                        assert.deepEqual(Object.keys(error.tables).sort(), ['qb_posts', 'qb_users'])
                        return true
                    },
                )
                await assert.rejects(table('qb_comments').insert({ post_id: 1, nope: 'x' }), UnknownColumnError)
                // Inside a transaction too: PostgreSQL refuses the rest of a failed transaction, so the columns are read outside it.
                await connection.transaction(async () => {
                    await assert.rejects(table('qb_posts').orderBy('nope').get(), (error: unknown) => {
                        assert.ok(error instanceof UnknownColumnError)
                        assert.ok((error.tables.qb_posts ?? []).includes('title'))
                        return true
                    })
                })
            }))

        test('hostile values are bound, and hostile names are quoted, through every clause', () =>
            unit(async () => {
                await rolledBackHere(async () => {
                    const id = await table('qb_users').insertGetId({
                        name: hostile,
                        email: 'hostile@example.com',
                        active: true,
                        profile: { theme: hostile, languages: [hostile] },
                    })
                    const found = async (query: QueryBuilder) => numbers(await query.pluck('id'))
                    const users = () => table('qb_users')
                    assert.deepEqual(await found(users().where('name', hostile)), [id])
                    assert.deepEqual(await found(users().where('name', '!=', hostile).where('id', id)), [])
                    assert.deepEqual(await found(users().whereIn('name', [hostile, 'nobody'])), [id])
                    assert.deepEqual(await found(users().whereBetween('name', [hostile, hostile])), [id])
                    assert.deepEqual(await found(users().whereLike('name', '%drop table qb_posts%')), [id])
                    assert.deepEqual(await found(users().whereLike('name', hostile, { caseSensitive: true })), [id])
                    assert.deepEqual(await found(users().where('name', 'like', '%; -- %')), [id])
                    assert.deepEqual(await found(users().whereJsonContains('profile->theme', hostile)), [id])
                    assert.deepEqual(await found(users().whereJsonContains('profile->languages', hostile)), [id])
                    assert.deepEqual(await found(users().whereJsonContains(`profile->theme'); drop table qb_posts; --`, 'dark')), [])
                    assert.deepEqual(await found(users().whereRaw(sql`name = ${hostile}`)), [id])
                    assert.deepEqual(numbers(await users().select('id').groupBy('id', 'name').having('name', hostile).pluck('id')), [id])
                    assert.deepEqual(await found(users().where('id', id).whereExists(table('qb_users').where('name', hostile))), [id])
                    assert.equal(await users().where('id', id).update({ email: hostile }), 1)
                    assert.equal(await users().where('id', id).value('email'), hostile)
                    assert.equal(await table('qb_posts').count(), 5)
                })
                for (const run of [
                    () => table('qb_users').where(hostileColumn, 1).get(),
                    () => table('qb_users').select(hostileColumn).get(),
                    () => table('qb_users').orderBy(hostileColumn).get(),
                    () => table('qb_users').groupBy(hostileColumn).get(),
                    () => table('qb_users').whereColumn('id', hostileColumn).get(),
                    () =>
                        table('qb_users')
                            .where('id', 99)
                            .update({ [hostileColumn]: 1 }),
                    () => table('qb_users').insert({ [hostileColumn]: 1 }),
                ]) {
                    await assert.rejects(run(), UnknownColumnError)
                }
                await assert.rejects(table(`qb_users"; drop table qb_posts; --`).get(), (error: unknown) => {
                    assert.ok(error instanceof QueryError && error.kind === 'unknownTable', String(error))
                    return true
                })
                assert.throws(() => table('qb_users').orderBy('id', 'desc; drop table qb_posts' as 'desc'), InvalidQueryError)
                assert.throws(() => table('qb_users').where('id', '= 1; drop table qb_posts; --' as '=', 1), InvalidQueryError)
                assert.throws(() => table('qb_users').limit('1; drop table qb_posts' as unknown as number), InvalidQueryError)
                assert.throws(
                    () => table('qb_users').whereFullText('name', 'x', { language: "english'); drop table qb_posts; --" }),
                    InvalidQueryError,
                )
                assert.throws(() => table('qb_users').whereRaw(`id = 1` as unknown as ReturnType<typeof sql>), InvalidQueryError)
                assert.equal(await table('qb_posts').count(), 5)
            }))

        test('a builder is never changed by the clauses added to it', () =>
            unit(async () => {
                const base = table('qb_posts').where('user_id', 1)
                const before = base.toSql()
                const narrower = base.where('votes', 25)
                const ordered = base.orderByDesc('id').limit(1)
                base.select('title').join('qb_users', 'qb_users.id', 'qb_posts.user_id').lockForUpdate().union(narrower).all()
                assert.deepEqual(base.toSql(), before)
                assert.deepEqual(await ids(narrower), [2])
                assert.deepEqual(await ids(ordered), [2])
                assert.deepEqual(await ids(base.orderBy('id')), [1, 2])
                assert.equal(await base.count(), 2)
                assert.equal(await table('qb_posts').count(), 5)
            }))

        test('every statement is published on mimar:db.query', () =>
            unit(async () => {
                const events: QueryEvent[] = []
                const subscriber = { start: (event: QueryEvent) => void events.push(event) }
                databaseQueryChannel.subscribe(subscriber)
                try {
                    await table('qb_posts').where('id', 1).first()
                    await table('qb_posts').count()
                    await rolledBackHere(async () => {
                        await table('qb_comments').insert({ post_id: 1, body: 'Seen' })
                    })
                } finally {
                    databaseQueryChannel.unsubscribe(subscriber)
                }
                const operations = events.map((event) => event.operation)
                assert.deepEqual(operations.slice(0, 2), ['select', 'select'])
                assert.ok(operations.includes('insert'))
                assert.ok(events.every((event) => event.connection === 'conformance'))
            }))
    })
}
