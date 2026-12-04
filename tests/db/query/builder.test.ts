// The SQL each grammar writes for the builder's clauses and terminals, and the builder's rules that need no database.
// The grammar conformance suite (src/testing/conformance/query-builder.ts) runs the same features against the
// databases and compares results; these pin the text.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import type { Grammar, Row } from '../../../src/db/contract.ts'
import { db } from '../../../src/db/db.ts'
import { InvalidQueryError, UnscopedWriteError, UnsupportedByDatabaseError } from '../../../src/db/errors.ts'
import { MariadbGrammar, MysqlGrammar } from '../../../src/db/grammars/mysql.ts'
import { PgsqlGrammar } from '../../../src/db/grammars/pgsql.ts'
import { globPattern, SqliteGrammar } from '../../../src/db/grammars/sqlite.ts'
import { InvalidIdentifierError, sql } from '../../../src/db/sql.ts'
import { QueryBuilder, type QueryRunner, type QuerySource } from '../../../src/db/query/builder.ts'
import { emptyState, parseJsonPath } from '../../../src/db/query/state.ts'

const grammars = { sqlite: new SqliteGrammar(), pgsql: new PgsqlGrammar(), mysql: new MysqlGrammar(), mariadb: new MariadbGrammar() }
type GrammarName = keyof typeof grammars

/** A builder whose statements are recorded, not run. */
function recorder(grammar: Grammar, rows: Row[] = []) {
    const statements: [string, unknown[]][] = []
    const runner: QueryRunner = {
        name: 'test',
        grammar,
        run: async (query) => {
            const { sql, bindings } = query.compile(grammar)
            statements.push([sql, [...bindings]])
            return { rows, affected: 0, insertId: 1 }
        },
        cursor: async function* () {},
        columns: async () => [],
    }
    const table = (name: string, source: Partial<QuerySource<Row>> = {}) =>
        new QueryBuilder<Row>({ runner: () => runner, ...source }, { ...emptyState, from: { type: 'table', name } })
    return { table, statements }
}

type Table = ReturnType<typeof recorder>['table']
type Expected = [string, unknown[]] | 'UnsupportedByDatabaseError'

const cases: Record<string, { run: (t: Table) => Promise<unknown> } & Record<GrammarName, Expected>> = {
    select: {
        run: (t) =>
            t('posts as p')
                .select('p.id', 'title as heading')
                .distinct()
                .join('users as u', 'u.id', 'p.user_id')
                .where('votes', '>', 1)
                .orWhere((q) => q.whereNull('a').whereIn('id', [1, 2]))
                .groupBy('p.id')
                .having('p.id', '>', 0)
                .orderByDesc('p.id')
                .limit(5)
                .offset(10)
                .lockForUpdate()
                .skipLocked()
                .get(),
        sqlite: [
            'select distinct "p"."id", "title" as "heading" from "posts" as "p" inner join "users" as "u" on "u"."id" = "p"."user_id" where "votes" > ? or ("a" is null and "id" in (?, ?)) group by "p"."id" having "p"."id" > ? order by "p"."id" desc limit 5 offset 10',
            [1, 1, 2, 0],
        ],
        pgsql: [
            'select distinct "p"."id", "title" as "heading" from "posts" as "p" inner join "users" as "u" on "u"."id" = "p"."user_id" where "votes" > $1 or ("a" is null and "id" in ($2, $3)) group by "p"."id" having "p"."id" > $4 order by "p"."id" desc limit 5 offset 10 for update skip locked',
            [1, 1, 2, 0],
        ],
        mysql: [
            'select distinct `p`.`id`, `title` as `heading` from `posts` as `p` inner join `users` as `u` on `u`.`id` = `p`.`user_id` where `votes` > ? or (`a` is null and `id` in (?, ?)) group by `p`.`id` having `p`.`id` > ? order by `p`.`id` desc limit 5 offset 10 for update skip locked',
            [1, 1, 2, 0],
        ],
        mariadb: [
            'select distinct `p`.`id`, `title` as `heading` from `posts` as `p` inner join `users` as `u` on `u`.`id` = `p`.`user_id` where `votes` > ? or (`a` is null and `id` in (?, ?)) group by `p`.`id` having `p`.`id` > ? order by `p`.`id` desc limit 5 offset 10 for update skip locked',
            [1, 1, 2, 0],
        ],
    },
    subqueries: {
        run: (t) => {
            const comments = t('comments').whereColumn('comments.post_id', 'posts.id')
            return t('posts')
                .select('posts.*')
                .selectSub(comments.selectRaw(sql`count(*)`), 'commentsCount')
                .where(comments.selectRaw(sql`count(*)`), '>=', 2)
                .orWhereNot(comments.selectRaw(sql`max(votes)`), '<', t('votes').selectRaw(sql`avg(votes)`))
                .get()
        },
        sqlite: [
            'select "posts".*, (select count(*) from "comments" where "comments"."post_id" = "posts"."id") as "commentsCount" from "posts" where (select count(*) from "comments" where "comments"."post_id" = "posts"."id") >= ? or not ((select max(votes) from "comments" where "comments"."post_id" = "posts"."id") < (select avg(votes) from "votes"))',
            [2],
        ],
        pgsql: [
            'select "posts".*, (select count(*) from "comments" where "comments"."post_id" = "posts"."id") as "commentsCount" from "posts" where (select count(*) from "comments" where "comments"."post_id" = "posts"."id") >= $1 or not ((select max(votes) from "comments" where "comments"."post_id" = "posts"."id") < (select avg(votes) from "votes"))',
            [2],
        ],
        mysql: [
            'select `posts`.*, (select count(*) from `comments` where `comments`.`post_id` = `posts`.`id`) as `commentsCount` from `posts` where (select count(*) from `comments` where `comments`.`post_id` = `posts`.`id`) >= ? or not ((select max(votes) from `comments` where `comments`.`post_id` = `posts`.`id`) < (select avg(votes) from `votes`))',
            [2],
        ],
        mariadb: [
            'select `posts`.*, (select count(*) from `comments` where `comments`.`post_id` = `posts`.`id`) as `commentsCount` from `posts` where (select count(*) from `comments` where `comments`.`post_id` = `posts`.`id`) >= ? or not ((select max(votes) from `comments` where `comments`.`post_id` = `posts`.`id`) < (select avg(votes) from `votes`))',
            [2],
        ],
    },
    offset: {
        run: (t) => t('posts').offset(5).sharedLock().get(),
        sqlite: ['select * from "posts" limit -1 offset 5', []],
        pgsql: ['select * from "posts" offset 5 for share', []],
        mysql: ['select * from `posts` limit 18446744073709551615 offset 5 for share', []],
        mariadb: ['select * from `posts` limit 18446744073709551615 offset 5 lock in share mode', []],
    },
    like: {
        run: (t) =>
            t('posts')
                .where('title', 'ilike', 'a%')
                .where('title', 'like', 'b%')
                .whereLike('body', 'c%')
                .whereNotLike('body', 'D%', { caseSensitive: true })
                .get(),
        sqlite: [
            'select * from "posts" where lower("title") like lower(?) and "title" like ? and lower("body") like lower(?) and "body" not glob ?',
            ['a%', 'b%', 'c%', 'D*'],
        ],
        pgsql: [
            'select * from "posts" where "title"::text ilike $1 and "title"::text like $2 and "body"::text ilike $3 and "body"::text not like $4',
            ['a%', 'b%', 'c%', 'D%'],
        ],
        mysql: [
            'select * from `posts` where lower(`title`) like lower(?) and `title` like ? and lower(`body`) like lower(?) and `body` not like cast(? as binary)',
            ['a%', 'b%', 'c%', 'D%'],
        ],
        mariadb: [
            'select * from `posts` where lower(`title`) like lower(?) and `title` like ? and lower(`body`) like lower(?) and `body` not like cast(? as binary)',
            ['a%', 'b%', 'c%', 'D%'],
        ],
    },
    dates: {
        run: (t) => t('posts').whereDate('at', '2026-01-01').whereYear('at', '>', 2020).whereTime('at', '10:00:00').get(),
        sqlite: [
            'select * from "posts" where date("at") = ? and cast(strftime(\'%Y\', "at") as integer) > ? and time("at") = ?',
            ['2026-01-01', 2020, '10:00:00'],
        ],
        pgsql: [
            'select * from "posts" where "at"::date = $1 and extract(year from "at") > $2 and "at"::time = $3',
            ['2026-01-01', 2020, '10:00:00'],
        ],
        mysql: ['select * from `posts` where date(`at`) = ? and year(`at`) > ? and time(`at`) = ?', ['2026-01-01', 2020, '10:00:00']],
        mariadb: ['select * from `posts` where date(`at`) = ? and year(`at`) > ? and time(`at`) = ?', ['2026-01-01', 2020, '10:00:00']],
    },
    json: {
        run: (t) =>
            t('users')
                .whereJsonContains('profile->languages[0]', 'en')
                .whereJsonDoesntContain('tags', 'x')
                .whereJsonLength('profile->languages', '>', 1)
                .get(),
        sqlite: [
            'select * from "users" where (exists (select 1 from json_each("profile", ?) where typeof(key) != \'text\' and value is ?)) and not (exists (select 1 from json_each("tags", ?) where typeof(key) != \'text\' and value is ?)) and case when json_type("profile", ?) = \'array\' then json_array_length("profile", ?) end > ?',
            ['$."languages"[0]', 'en', '$', 'x', '$."languages"', '$."languages"', 1],
        ],
        pgsql: [
            'select * from "users" where ("profile" -> $1::text -> $2::int)::jsonb @> $3::jsonb and not coalesce(("tags")::jsonb @> $4::jsonb, false) and case when jsonb_typeof(("profile" -> $5::text)::jsonb) = \'array\' then jsonb_array_length(("profile" -> $6::text)::jsonb) end > $7',
            ['languages', 0, '"en"', '"x"', 'languages', 'languages', 1],
        ],
        mysql: [
            "select * from `users` where json_contains(`profile`, ?, ?) and not coalesce(json_contains(`tags`, ?, ?), 0) and case when json_type(json_extract(`profile`, ?)) = 'ARRAY' then json_length(`profile`, ?) end > ?",
            ['"en"', '$."languages"[0]', '"x"', '$', '$."languages"', '$."languages"', 1],
        ],
        mariadb: [
            "select * from `users` where json_contains(`profile`, ?, ?) and not coalesce(json_contains(`tags`, ?, ?), 0) and case when json_type(json_extract(`profile`, ?)) = 'ARRAY' then json_length(`profile`, ?) end > ?",
            ['"en"', '$."languages"[0]', '"x"', '$', '$."languages"', '$."languages"', 1],
        ],
    },
    union: {
        run: (t) => t('a').select('id').union(t('b').select('id').limit(3)).unionAll(t('c').select('id')).orderBy('id').limit(10).get(),
        sqlite: [
            'select * from (select "id" from "a") union select * from (select "id" from "b" limit 3) union all select * from (select "id" from "c") order by "id" asc limit 10',
            [],
        ],
        pgsql: [
            '(select "id" from "a") union (select "id" from "b" limit 3) union all (select "id" from "c") order by "id" asc limit 10',
            [],
        ],
        mysql: [
            '(select `id` from `a`) union (select `id` from `b` limit 3) union all (select `id` from `c`) order by `id` asc limit 10',
            [],
        ],
        mariadb: [
            '(select `id` from `a`) union (select `id` from `b` limit 3) union all (select `id` from `c`) order by `id` asc limit 10',
            [],
        ],
    },
    random: {
        run: (t) => t('a').inRandomOrder().get(),
        sqlite: ['select * from "a" order by random()', []],
        pgsql: ['select * from "a" order by random()', []],
        mysql: ['select * from `a` order by rand()', []],
        mariadb: ['select * from `a` order by rand()', []],
    },
    count: {
        run: (t) => t('posts').groupBy('user_id').count(),
        sqlite: ['select count(*) as "aggregate" from (select 1 as mimar_one from "posts" group by "user_id") as "mimar_aggregate"', []],
        pgsql: ['select count(*) as "aggregate" from (select 1 as mimar_one from "posts" group by "user_id") as "mimar_aggregate"', []],
        mysql: ['select count(*) as `aggregate` from (select 1 as mimar_one from `posts` group by `user_id`) as `mimar_aggregate`', []],
        mariadb: ['select count(*) as `aggregate` from (select 1 as mimar_one from `posts` group by `user_id`) as `mimar_aggregate`', []],
    },
    sum: {
        run: (t) => t('posts').where('a', 1).orderBy('id').sum('votes'),
        sqlite: ['select sum("votes") as "aggregate" from "posts" where "a" = ?', [1]],
        pgsql: ['select sum("votes") as "aggregate" from "posts" where "a" = $1', [1]],
        mysql: ['select sum(`votes`) as `aggregate` from `posts` where `a` = ?', [1]],
        mariadb: ['select sum(`votes`) as `aggregate` from `posts` where `a` = ?', [1]],
    },
    exists: {
        run: (t) => t('posts').where('a', 1).exists(),
        sqlite: ['select exists(select 1 from "posts" where "a" = ?) as "mimar_exists"', [1]],
        pgsql: ['select exists(select 1 from "posts" where "a" = $1) as "mimar_exists"', [1]],
        mysql: ['select exists(select 1 from `posts` where `a` = ?) as `mimar_exists`', [1]],
        mariadb: ['select exists(select 1 from `posts` where `a` = ?) as `mimar_exists`', [1]],
    },
    insert: {
        run: (t) =>
            t('posts').insert([
                { a: 1, b: sql`now()` },
                { b: 2, a: 3 },
            ]),
        sqlite: ['insert into "posts" ("a", "b") values (?, now()), (?, ?)', [1, 3, 2]],
        pgsql: ['insert into "posts" ("a", "b") values ($1, now()), ($2, $3)', [1, 3, 2]],
        mysql: ['insert into `posts` (`a`, `b`) values (?, now()), (?, ?)', [1, 3, 2]],
        mariadb: ['insert into `posts` (`a`, `b`) values (?, now()), (?, ?)', [1, 3, 2]],
    },
    insertDefaults: {
        run: (t) => t('posts').insert({}),
        sqlite: ['insert into "posts" default values', []],
        pgsql: ['insert into "posts" default values', []],
        mysql: ['insert into `posts` () values ()', []],
        mariadb: ['insert into `posts` () values ()', []],
    },
    insertGetId: {
        run: (t) => t('posts').insertGetId({ a: 1 }),
        sqlite: ['insert into "posts" ("a") values (?) returning "id"', [1]],
        pgsql: ['insert into "posts" ("a") values ($1) returning "id"', [1]],
        mysql: ['insert into `posts` (`a`) values (?)', [1]],
        mariadb: ['insert into `posts` (`a`) values (?)', [1]],
    },
    insertOrIgnore: {
        run: (t) => t('posts').insertOrIgnore({ a: 1 }),
        sqlite: ['insert into "posts" ("a") values (?) on conflict do nothing', [1]],
        pgsql: ['insert into "posts" ("a") values ($1) on conflict do nothing', [1]],
        mysql: ['insert ignore into `posts` (`a`) values (?)', [1]],
        mariadb: ['insert ignore into `posts` (`a`) values (?)', [1]],
    },
    upsert: {
        run: (t) => t('users').upsert([{ email: 'e', name: 'n' }], 'email'),
        sqlite: [
            'insert into "users" ("email", "name") values (?, ?) on conflict ("email") do update set "name" = excluded."name"',
            ['e', 'n'],
        ],
        pgsql: [
            'insert into "users" ("email", "name") values ($1, $2) on conflict ("email") do update set "name" = excluded."name"',
            ['e', 'n'],
        ],
        mysql: [
            'insert into `users` (`email`, `name`) values (?, ?) as `mimar_new` on duplicate key update `name` = `mimar_new`.`name`',
            ['e', 'n'],
        ],
        mariadb: ['insert into `users` (`email`, `name`) values (?, ?) on duplicate key update `name` = values(`name`)', ['e', 'n']],
    },
    upsertValues: {
        run: (t) => t('users').upsert({ email: 'e', name: 'n' }, ['email'], { name: sql`name || ${'!'}` }),
        sqlite: [
            'insert into "users" ("email", "name") values (?, ?) on conflict ("email") do update set "name" = name || ?',
            ['e', 'n', '!'],
        ],
        pgsql: [
            'insert into "users" ("email", "name") values ($1, $2) on conflict ("email") do update set "name" = name || $3',
            ['e', 'n', '!'],
        ],
        mysql: [
            'insert into `users` (`email`, `name`) values (?, ?) as `mimar_new` on duplicate key update `name` = name || ?',
            ['e', 'n', '!'],
        ],
        mariadb: ['insert into `users` (`email`, `name`) values (?, ?) on duplicate key update `name` = name || ?', ['e', 'n', '!']],
    },
    update: {
        run: (t) => t('posts').where('id', 1).update({ title: 't', 'posts.votes': 2 }),
        sqlite: ['update "posts" set "title" = ?, "votes" = ? where "id" = ?', ['t', 2, 1]],
        pgsql: ['update "posts" set "title" = $1, "votes" = $2 where "id" = $3', ['t', 2, 1]],
        mysql: ['update `posts` set `title` = ?, `posts`.`votes` = ? where `id` = ?', ['t', 2, 1]],
        mariadb: ['update `posts` set `title` = ?, `posts`.`votes` = ? where `id` = ?', ['t', 2, 1]],
    },
    updateLimit: {
        run: (t) => t('posts').all().orderBy('id').limit(2).update({ title: 't' }),
        sqlite: ['update "posts" set "title" = ? where rowid in (select "posts".rowid from "posts" order by "id" asc limit 2)', ['t']],
        pgsql: ['update "posts" set "title" = $1 where ctid in (select "posts".ctid from "posts" order by "id" asc limit 2)', ['t']],
        mysql: ['update `posts` set `title` = ? order by `id` asc limit 2', ['t']],
        mariadb: ['update `posts` set `title` = ? order by `id` asc limit 2', ['t']],
    },
    updateJoin: {
        run: (t) => t('posts as p').join('users', 'users.id', 'p.user_id').where('users.active', false).update({ 'p.votes': 0 }),
        sqlite: [
            'update "posts" as "p" set "votes" = ? where rowid in (select "p".rowid from "posts" as "p" inner join "users" on "users"."id" = "p"."user_id" where "users"."active" = ?)',
            [0, false],
        ],
        pgsql: [
            'update "posts" as "p" set "votes" = $1 where ctid in (select "p".ctid from "posts" as "p" inner join "users" on "users"."id" = "p"."user_id" where "users"."active" = $2)',
            [0, false],
        ],
        mysql: [
            'update `posts` as `p` inner join `users` on `users`.`id` = `p`.`user_id` set `p`.`votes` = ? where `users`.`active` = ?',
            [0, false],
        ],
        mariadb: [
            'update `posts` as `p` inner join `users` on `users`.`id` = `p`.`user_id` set `p`.`votes` = ? where `users`.`active` = ?',
            [0, false],
        ],
    },
    increment: {
        run: (t) => t('posts').where('id', 1).increment('votes', 2, { title: 'x' }),
        sqlite: ['update "posts" set "title" = ?, "votes" = "votes" + ? where "id" = ?', ['x', 2, 1]],
        pgsql: ['update "posts" set "title" = $1, "votes" = "votes" + $2 where "id" = $3', ['x', 2, 1]],
        mysql: ['update `posts` set `title` = ?, `votes` = `votes` + ? where `id` = ?', ['x', 2, 1]],
        mariadb: ['update `posts` set `title` = ?, `votes` = `votes` + ? where `id` = ?', ['x', 2, 1]],
    },
    delete: {
        run: (t) => t('posts').where('id', 1).delete(),
        sqlite: ['delete from "posts" where "id" = ?', [1]],
        pgsql: ['delete from "posts" where "id" = $1', [1]],
        mysql: ['delete from `posts` where `id` = ?', [1]],
        mariadb: ['delete from `posts` where `id` = ?', [1]],
    },
    deleteLimit: {
        run: (t) => t('posts').all().orderBy('id').limit(1).delete(),
        sqlite: ['delete from "posts" where rowid in (select "posts".rowid from "posts" order by "id" asc limit 1)', []],
        pgsql: ['delete from "posts" where ctid in (select "posts".ctid from "posts" order by "id" asc limit 1)', []],
        mysql: ['delete from `posts` order by `id` asc limit 1', []],
        mariadb: ['delete from `posts` order by `id` asc limit 1', []],
    },
    deleteJoin: {
        run: (t) => t('comments').join('posts', 'posts.id', 'comments.post_id').where('posts.user_id', 1).delete(),
        sqlite: [
            'delete from "comments" where rowid in (select "comments".rowid from "comments" inner join "posts" on "posts"."id" = "comments"."post_id" where "posts"."user_id" = ?)',
            [1],
        ],
        pgsql: [
            'delete from "comments" where ctid in (select "comments".ctid from "comments" inner join "posts" on "posts"."id" = "comments"."post_id" where "posts"."user_id" = $1)',
            [1],
        ],
        mysql: [
            'delete `comments` from `comments` inner join `posts` on `posts`.`id` = `comments`.`post_id` where `posts`.`user_id` = ?',
            [1],
        ],
        mariadb: [
            'delete `comments` from `comments` inner join `posts` on `posts`.`id` = `comments`.`post_id` where `posts`.`user_id` = ?',
            [1],
        ],
    },
    fullText: {
        run: (t) => t('posts').whereFullText(['title', 'body'], 'data', { mode: 'boolean' }).get(),
        sqlite: 'UnsupportedByDatabaseError',
        pgsql: [
            "select * from \"posts\" where (to_tsvector('english', coalesce(\"title\", '')) || to_tsvector('english', coalesce(\"body\", ''))) @@ websearch_to_tsquery('english', $1)",
            ['data'],
        ],
        mysql: ['select * from `posts` where match (`title`, `body`) against (? in boolean mode)', ['data']],
        mariadb: ['select * from `posts` where match (`title`, `body`) against (? in boolean mode)', ['data']],
    },
}

describe('query builder SQL', () => {
    for (const [name, expected] of Object.entries(cases)) {
        test(name, async () => {
            for (const grammarName of Object.keys(grammars) as GrammarName[]) {
                const { table, statements } = recorder(grammars[grammarName])
                const want = expected[grammarName]
                if (want === 'UnsupportedByDatabaseError') {
                    await assert.rejects(expected.run(table), UnsupportedByDatabaseError, grammarName)
                    continue
                }
                await expected.run(table)
                assert.deepEqual(statements[0], want, grammarName)
            }
        })
    }
})

describe('query builder', () => {
    const { table, statements } = recorder(grammars.pgsql)

    test('a clause returns a new builder and leaves the one it was called on as it was', () => {
        const base = table('posts').where('user_id', 1)
        const before = base.toSql()
        const derived = [
            base.select('id'),
            base.addSelect('id'),
            base.distinct(),
            base.where('a', 1),
            base.orWhere((query) => query.where('b', 2)),
            base.whereIn('id', [1]),
            base.join('users', 'users.id', 'posts.user_id'),
            base.groupBy('id'),
            base.having('id', 1),
            base.orderBy('id'),
            base.limit(1),
            base.offset(1),
            base.lockForUpdate(),
            base.union(table('archived')),
            base.all(),
        ]
        assert.deepEqual(base.toSql(), before)
        assert.equal(new Set(derived).size, derived.length)
        for (const query of derived) assert.notEqual(query, base)
    })

    test('toSql() runs nothing', () => {
        const count = statements.length
        table('posts').where('id', 1).toSql()
        assert.equal(statements.length, count)
    })

    test('values are bound and names quoted in every grammar, whatever they hold', () => {
        const hostile = `x'); drop table posts; -- " \` $1 ? %`
        for (const grammar of Object.values(grammars)) {
            const { table } = recorder(grammar)
            const queries = [
                table('posts').where('title', hostile),
                table('posts').where('title', 'like', hostile),
                table('posts').whereIn('title', [hostile]),
                table('posts').whereBetween('title', [hostile, hostile]),
                table('posts').whereLike('title', hostile),
                table('posts').whereNotLike('title', hostile, { caseSensitive: true }),
                table('posts').having('title', hostile),
                table('posts').whereDate('at', hostile),
                table('posts').whereJsonLength(`data->${hostile}`, 1),
                table('posts').whereRaw(sql`title = ${hostile}`),
                table('posts').whereExists(table('tags').where('name', hostile)),
            ]
            for (const query of queries) {
                const { sql: text, bindings } = query.toSql()
                assert.ok(!text.includes('drop table'), `${grammar.name}: ${text}`)
                assert.ok(
                    bindings.some((value) => String(value).includes('drop table')),
                    grammar.name,
                )
            }
            const quote = grammar.quoteIdentifier('"').slice(0, 1)
            const { sql: text } = table('posts').where(`title${quote} = 1; drop table posts; --`, 1).toSql()
            assert.ok(text.includes(`${quote}title${quote}${quote} = 1; drop table posts; --${quote}`), `${grammar.name}: ${text}`)
        }
    })

    test('an empty whereIn matches nothing, an empty whereNotIn everything', () => {
        assert.equal(table('posts').whereIn('id', []).toSql().sql, 'select * from "posts" where 1 = 0')
        assert.equal(table('posts').whereNotIn('id', []).toSql().sql, 'select * from "posts" where 1 = 1')
    })

    test('null comparisons become is null and is not null', () => {
        assert.equal(table('posts').where('a', null).toSql().sql, 'select * from "posts" where "a" is null')
        assert.equal(table('posts').where('a', '!=', null).toSql().sql, 'select * from "posts" where "a" is not null')
        assert.equal(table('posts').whereNot('a', null).toSql().sql, 'select * from "posts" where not ("a" is null)')
    })

    test('mistakes are clear errors, before anything runs', async () => {
        const posts = table('posts')
        assert.throws(() => posts.where('a', '=>' as '=', 1), InvalidQueryError)
        assert.throws(() => posts.where('a', undefined), /undefined for "a"/)
        assert.throws(() => posts.where('a', '<', null), /whereNull/)
        assert.throws(() => posts.where('', 1), InvalidQueryError)
        assert.throws(() => (posts.where as (...args: unknown[]) => unknown)('a', '=', 1, 2), InvalidQueryError)
        assert.throws(() => posts.whereIn('a', new Set([1]) as never), InvalidQueryError)
        assert.throws(() => posts.whereIn('a', [1, undefined]), InvalidQueryError)
        assert.throws(() => posts.whereBetween('a', [1] as never), InvalidQueryError)
        assert.throws(() => posts.whereRaw('a = 1' as never), /sql`…`/)
        assert.throws(() => posts.orderBy('a', 'sideways' as 'asc'), InvalidQueryError)
        assert.throws(() => posts.limit(-1), InvalidQueryError)
        assert.throws(() => posts.limit(1.5), InvalidQueryError)
        assert.throws(() => posts.forPage(0), InvalidQueryError)
        assert.throws(() => posts.where(() => undefined as never), /must return the query/)
        assert.throws(() => posts.when(true, () => undefined as never), /must return the query/)
        assert.throws(() => posts.whereFullText('a', 'b', { language: 'english; drop' }), InvalidQueryError)
        assert.throws(() => posts.whereJsonContains('a', undefined), InvalidQueryError)
        assert.throws(() => posts.join('users', () => 'users' as never), /must return the join/)
        assert.throws(() => posts.select('a\0').toSql(), InvalidIdentifierError)
        assert.throws(() => posts.where('a.', 1).toSql(), InvalidIdentifierError)
        assert.throws(() => db.table(''), InvalidQueryError)
        await assert.rejects(posts.update({ a: 1 }), UnscopedWriteError)
        await assert.rejects(posts.delete(), UnscopedWriteError)
        await assert.rejects(posts.increment('a'), UnscopedWriteError)
        await assert.rejects(posts.where('id', 1).update({}), /no values/)
        await assert.rejects(posts.where('id', 1).increment('a', Number.NaN), InvalidQueryError)
        await assert.rejects(posts.insert([{ a: 1 }, { b: 1 }]), /different columns/)
        await assert.rejects(posts.upsert({ a: 1 }, []), /unique index/)
        await assert.rejects(
            posts.chunk(10, () => {}),
            /orderBy/,
        )
        await assert.rejects(posts.where('id', 1).groupBy('a').sum('b'), InvalidQueryError)
        assert.throws(() => table('posts').joinSub(posts, '', 'a', 'b'), InvalidQueryError)
        assert.throws(() => table('posts').selectSub(posts, ''), InvalidQueryError)
        assert.throws(() => table('posts').where(posts, '=', null), /whereNotExists/)
    })

    test('a write without a where clause runs once all() says every row is meant', async () => {
        const { table, statements } = recorder(grammars.sqlite)
        await table('posts').all().delete()
        assert.deepEqual(statements.at(-1), ['delete from "posts"', []])
    })

    test('a builder made outside a unit of work finds its connection when it runs', async () => {
        const query = db.table('posts').where('id', 1)
        await assert.rejects(query.get(), /db\.table\(\) was called outside an application scope/)
    })

    test('models map column names and make the rows', async () => {
        const snake = (name: string) => name.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`)
        const { table, statements } = recorder(grammars.sqlite, [{ id: 1, published_at: null }])
        const posts = table('posts', {
            column: snake,
            hydrate: (row) => ({ ...row, hydrated: true }),
            key: 'postId',
        })
        const rows = await posts
            .select('id', 'publishedAt as published')
            .where('userId', 1)
            .where((query) => query.whereNull('deletedAt'))
            .orderBy('posts.createdAt')
            .get()
        assert.deepEqual(statements.at(-1), [
            'select "id", "published_at" as "published" from "posts" where "user_id" = ? and ("deleted_at" is null) order by "posts"."created_at" asc',
            [1],
        ])
        assert.deepEqual(rows, [{ id: 1, published_at: null, hydrated: true }])
        await posts.find(7)
        assert.deepEqual(statements.at(-1), ['select * from "posts" where "post_id" = ? limit 1', [7]])
        await posts.where('postId', 1).update({ viewCount: 2 })
        assert.deepEqual(statements.at(-1), ['update "posts" set "view_count" = ? where "post_id" = ?', [2, 1]])
    })

    test('JSON paths and glob patterns', () => {
        assert.deepEqual(parseJsonPath('profile->languages[0]->name'), { column: 'profile', path: ['languages', 0, 'name'] })
        assert.deepEqual(parseJsonPath('tags'), { column: 'tags', path: [] })
        assert.deepEqual(parseJsonPath('matrix->rows[1][2]'), { column: 'matrix', path: ['rows', 1, 2] })
        assert.equal(globPattern('a%b_c*d?e[f'), 'a*b?c[*]d[?]e[[]f')
    })
})
