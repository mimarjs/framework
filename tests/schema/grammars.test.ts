// The statements each schema grammar compiles, without a database: create, alter and change, on SQLite,
// PostgreSQL, MySQL and MariaDB. The conformance suites run them against real databases; these pin their text.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { DatabaseManager, UnsupportedByDatabaseError } from 'mimarjs/db'
import { type Blueprint, indexName, SchemaBuilder, SchemaDefinitionError } from 'mimarjs/schema'

const manager = new DatabaseManager({
    config: {
        default: 'sqlite',
        connections: {
            sqlite: { driver: 'sqlite', database: ':memory:' },
            pgsql: { url: 'postgres://user:secret@127.0.0.1:5432/app' },
            mysql: { url: 'mysql://user:secret@127.0.0.1:3306/app' },
            mariadb: { url: 'mariadb://user:secret@127.0.0.1:3306/app' },
        },
    },
    basePath: '/tmp',
})

const builder = (name: string) => new SchemaBuilder(manager.connection(name))

const posts = (table: Blueprint) => {
    table.id()
    table.foreignId('user_id').constrained('users').cascadeOnDelete()
    table.string('title')
    table.text('body').nullable().comment("The post's body")
    table.integer('votes').default(0)
    table.enum('status', ['draft', 'published']).default('draft')
    table.boolean('featured').default(false)
    table.json('meta').nullable()
    table.decimal('price', 8, 2).unsigned().nullable()
    table.date('day').useCurrent()
    table.timestamp('published_at').nullable()
    table.timestamps()
    table.index(['user_id', 'published_at'])
    table.fullText(['title', 'body'])
}

const alterPosts = (table: Blueprint) => {
    table.string('slug').nullable().unique().after('title')
    table.renameIndex('posts_user_id_published_at_index', 'posts_by_user')
    table.dropForeign(['user_id'])
}

const changePosts = (table: Blueprint) => {
    table.string('title', 500).nullable().change()
    table.dropColumn('votes')
    table.renameColumn('body', 'content')
}

const tokens = (grammar: string) => (table: Blueprint) => {
    table.uuid('id').primary()
    table.foreignUlid('owner_id').nullable().constrained('owners').nullOnDelete()
    table.string('value').default("it's a \\ test")
    if (grammar !== 'sqlite') table.vector('embedding', 3).nullable()
}

const expected: Record<string, Record<'create' | 'alter' | 'change' | 'tokens', string[] | null>> = {
    sqlite: {
        create: [
            'create table "posts" ("id" integer primary key autoincrement not null, "user_id" integer not null, "title" varchar(255) not null, "body" text null, "votes" integer not null default 0, "status" varchar(255) not null default \'draft\' check ("status" in (\'draft\', \'published\')), "featured" boolean not null default 0, "meta" json null, "price" decimal(8, 2) null, "day" date not null default (date(\'now\')), "published_at" timestamp null, "created_at" timestamp not null default (strftime(\'%Y-%m-%d %H:%M:%f000\', \'now\')), "updated_at" timestamp not null default (strftime(\'%Y-%m-%d %H:%M:%f000\', \'now\')), constraint "posts_user_id_foreign" foreign key ("user_id") references "users" ("id") on delete cascade)',
            'create index "posts_user_id_published_at_index" on "posts" ("user_id", "published_at")',
        ],
        alter: null,
        change: null,
        tokens: [
            'create table "tokens" ("id" varchar(36) not null, "owner_id" char(26) null, "value" varchar(255) not null default \'it\'\'s a \\ test\', primary key ("id"), constraint "tokens_owner_id_foreign" foreign key ("owner_id") references "owners" ("id") on delete set null)',
        ],
    },
    pgsql: {
        create: [
            'create table "posts" ("id" bigserial not null primary key, "user_id" bigint not null, "title" varchar(255) not null, "body" text null, "votes" integer not null default 0, "status" varchar(255) not null default \'draft\' constraint "posts_status_check" check ("status" in (\'draft\', \'published\')), "featured" boolean not null default false, "meta" json null, "price" decimal(8, 2) null, "day" date not null default ((current_timestamp at time zone \'UTC\')::date), "published_at" timestamp(6) null, "created_at" timestamp(6) not null default (current_timestamp at time zone \'UTC\'), "updated_at" timestamp(6) not null default (current_timestamp at time zone \'UTC\'), constraint "posts_user_id_foreign" foreign key ("user_id") references "users" ("id") on delete cascade deferrable initially immediate)',
            'create index "posts_user_id_published_at_index" on "posts" ("user_id", "published_at")',
            'create index "posts_title_body_fulltext" on "posts" using gin ((to_tsvector(\'english\', coalesce("title", \'\')) || to_tsvector(\'english\', coalesce("body", \'\'))))',
            'comment on column "posts"."body" is \'The post\'\'s body\'',
        ],
        alter: [
            'alter table "posts" add column "slug" varchar(255) null',
            'create unique index "posts_slug_unique" on "posts" ("slug")',
            'alter index "posts_user_id_published_at_index" rename to "posts_by_user"',
            'alter table "posts" drop constraint "posts_user_id_foreign"',
        ],
        change: [
            'alter table "posts" alter column "title" type varchar(500) using "title"::varchar(500), alter column "title" drop not null, alter column "title" drop default, drop constraint if exists "posts_title_check"',
            'alter table "posts" drop column "votes"',
            'alter table "posts" rename column "body" to "content"',
        ],
        tokens: [
            'create table "tokens" ("id" uuid not null, "owner_id" char(26) null, "value" varchar(255) not null default \'it\'\'s a \\ test\', "embedding" vector(3) null, primary key ("id"), constraint "tokens_owner_id_foreign" foreign key ("owner_id") references "owners" ("id") on delete set null deferrable initially immediate)',
        ],
    },
    mysql: {
        create: [
            "create table `posts` (`id` bigint unsigned not null auto_increment primary key, `user_id` bigint unsigned not null, `title` varchar(255) not null, `body` text null comment 'The post''s body', `votes` int not null default 0, `status` enum('draft', 'published') not null default 'draft', `featured` tinyint(1) not null default 0, `meta` json null, `price` decimal(8, 2) unsigned null, `day` date not null default (curdate()), `published_at` datetime(6) null, `created_at` datetime(6) not null default current_timestamp(6), `updated_at` datetime(6) not null default current_timestamp(6), constraint `posts_user_id_foreign` foreign key (`user_id`) references `users` (`id`) on delete cascade)",
            'create index `posts_user_id_published_at_index` on `posts` (`user_id`, `published_at`)',
            'create fulltext index `posts_title_body_fulltext` on `posts` (`title`, `body`)',
        ],
        alter: [
            'alter table `posts` add column `slug` varchar(255) null after `title`',
            'create unique index `posts_slug_unique` on `posts` (`slug`)',
            'alter table `posts` rename index `posts_user_id_published_at_index` to `posts_by_user`',
            'alter table `posts` drop foreign key `posts_user_id_foreign`',
        ],
        change: [
            'alter table `posts` modify column `title` varchar(500) null',
            'alter table `posts` drop column `votes`',
            'alter table `posts` rename column `body` to `content`',
        ],
        tokens: [
            "create table `tokens` (`id` char(36) not null, `owner_id` char(26) null, `value` varchar(255) not null default 'it''s a \\\\ test', `embedding` vector(3) null, primary key (`id`), constraint `tokens_owner_id_foreign` foreign key (`owner_id`) references `owners` (`id`) on delete set null)",
        ],
    },
    mariadb: {
        create: [
            "create table `posts` (`id` bigint unsigned not null auto_increment primary key, `user_id` bigint unsigned not null, `title` varchar(255) not null, `body` text null comment 'The post''s body', `votes` int not null default 0, `status` enum('draft', 'published') not null default 'draft', `featured` tinyint(1) not null default 0, `meta` json null, `price` decimal(8, 2) unsigned null, `day` date not null default (curdate()), `published_at` datetime(6) null, `created_at` datetime(6) not null default current_timestamp(6), `updated_at` datetime(6) not null default current_timestamp(6), constraint `posts_user_id_foreign` foreign key (`user_id`) references `users` (`id`) on delete cascade)",
            'create index `posts_user_id_published_at_index` on `posts` (`user_id`, `published_at`)',
            'create fulltext index `posts_title_body_fulltext` on `posts` (`title`, `body`)',
        ],
        alter: [
            'alter table `posts` add column `slug` varchar(255) null after `title`',
            'create unique index `posts_slug_unique` on `posts` (`slug`)',
            'alter table `posts` rename index `posts_user_id_published_at_index` to `posts_by_user`',
            'alter table `posts` drop foreign key `posts_user_id_foreign`',
        ],
        change: [
            'alter table `posts` modify column `title` varchar(500) null',
            'alter table `posts` drop column `votes`',
            'alter table `posts` rename column `body` to `content`',
        ],
        tokens: [
            "create table `tokens` (`id` char(36) not null, `owner_id` char(26) null, `value` varchar(255) not null default 'it''s a \\\\ test', `embedding` vector(3) null, primary key (`id`), constraint `tokens_owner_id_foreign` foreign key (`owner_id`) references `owners` (`id`) on delete set null)",
        ],
    },
}

describe('schema grammars', () => {
    for (const [grammar, statements] of Object.entries(expected)) {
        test(`${grammar}: create`, () => {
            assert.deepEqual(builder(grammar).toSql('posts', posts), statements.create)
            assert.deepEqual(builder(grammar).toSql('tokens', tokens(grammar)), statements.tokens)
        })

        test(`${grammar}: alter and change`, () => {
            for (const [define, key] of [
                [alterPosts, 'alter'],
                [changePosts, 'change'],
            ] as const) {
                const wanted = statements[key]
                if (wanted === null) {
                    assert.throws(
                        () => builder(grammar).toSql('posts', define, 'alter'),
                        (error: unknown) =>
                            error instanceof SchemaDefinitionError &&
                            /by rebuilding the table .* so toSql\(\) cannot show it/.test(error.message),
                    )
                } else assert.deepEqual(builder(grammar).toSql('posts', define, 'alter'), wanted)
            }
        })
    }

    test('SQLite adds columns in place when it can, columns before indexes', () => {
        assert.deepEqual(
            builder('sqlite').toSql(
                'posts',
                (table) => {
                    table.string('slug').nullable().unique()
                    table.integer('rank').default(1)
                    table.dropIndex('posts_title_index')
                },
                'alter',
            ),
            [
                'alter table "posts" add column "slug" varchar(255) null',
                'alter table "posts" add column "rank" integer not null default 1',
                'create unique index "posts_slug_unique" on "posts" ("slug")',
                'drop index "posts_title_index"',
            ],
        )
    })

    test('a column the database has no type for is refused, saying which databases have it', () => {
        assert.throws(
            () =>
                builder('sqlite').toSql('items', (table) => {
                    table.vector('embedding', 3)
                }),
            (error: unknown) => error instanceof UnsupportedByDatabaseError && /SQLite has no vector type/.test(error.message),
        )
    })

    test('index names are table, columns and kind; a long one is shortened with a hash', () => {
        assert.equal(indexName('posts', 'index', ['user_id', 'published_at']), 'posts_user_id_published_at_index')
        assert.equal(indexName('posts', 'pkey', []), 'posts_pkey')
        const long = indexName('organization_memberships', 'unique', ['organization_id', 'user_id', 'invited_by_id'])
        assert.equal(long.length, 63)
        assert.match(long, /^organization_memberships_organization_id_user_id_invit_[0-9a-f]{8}$/)
        assert.equal(
            long,
            indexName('organization_memberships', 'unique', ['organization_id', 'user_id', 'invited_by_id']),
            'the same every time',
        )
    })

    test('a definition that cannot be compiled says what to write instead', () => {
        assert.throws(
            () =>
                builder('pgsql').toSql('posts', (table) => {
                    table.string('title')
                    table.text('title')
                }),
            SchemaDefinitionError,
        )
        assert.throws(
            () => builder('pgsql').toSql('posts', (async (table: Blueprint) => table.id()) as unknown as (table: Blueprint) => void),
            /returned a promise\. It only describes the table, so it is synchronous/,
        )
    })
})
