// The data both database-request servers read: 10 authors and 200 posts, the shape of Laravel's public benchmark.
// The tables are named bench_* so that the benchmark never touches an application's own tables.
import pg, { type Client } from 'pg'

const authors = 10
const posts = 200

export async function seed(url: string): Promise<void> {
    const client = new pg.Client({ connectionString: url })
    await client.connect()
    try {
        await drop(client)
        await client.query(`create table bench_users (
            id bigserial primary key,
            name varchar(255) not null,
            email varchar(255) not null,
            created_at timestamp(6) with time zone null,
            updated_at timestamp(6) with time zone null
        )`)
        await client.query(`create table bench_posts (
            id bigserial primary key,
            user_id bigint not null references bench_users (id),
            title varchar(255) not null,
            body text not null,
            published_at timestamp(6) with time zone null,
            created_at timestamp(6) with time zone null,
            updated_at timestamp(6) with time zone null
        )`)
        await client.query('create index bench_posts_created_at_index on bench_posts (created_at)')
        const start = Date.parse('2026-01-01T00:00:00Z')
        for (let index = 1; index <= authors; index++) {
            await client.query('insert into bench_users (name, email, created_at, updated_at) values ($1, $2, $3, $3)', [
                `Author ${index}`,
                `author${index}@example.com`,
                new Date(start),
            ])
        }
        const body = 'Lorem ipsum dolor sit amet, consectetur adipiscing elit. '.repeat(6).trim()
        for (let index = 1; index <= posts; index++) {
            const at = new Date(start + index * 3_600_000)
            await client.query(
                'insert into bench_posts (user_id, title, body, published_at, created_at, updated_at) values ($1, $2, $3, $4, $4, $4)',
                [((index - 1) % authors) + 1, `Post number ${index}`, body, at],
            )
        }
        await client.query('analyze bench_users')
        await client.query('analyze bench_posts')
    } finally {
        await client.end()
    }
}

async function drop(client: Client): Promise<void> {
    await client.query('drop table if exists bench_posts')
    await client.query('drop table if exists bench_users')
}

export async function unseed(url: string): Promise<void> {
    const client = new pg.Client({ connectionString: url })
    await client.connect()
    try {
        await drop(client)
    } finally {
        await client.end()
    }
}
