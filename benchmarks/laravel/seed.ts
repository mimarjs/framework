// The data of Laravel's public framework benchmark: 10 authors and 200 chirps, every timestamp 2026-01-01 00:00:00,
// chirp n written by author ((n - 1) % 10) + 1, in MySQL as there. Its tables are `authors` and `chirps`; here they are
// named bench_* so that the benchmark never touches an application's own tables.
import mysql from 'mysql2/promise'

export async function seedChirps(url: string): Promise<void> {
    const connection = await mysql.createConnection(url)
    try {
        await dropChirps(connection)
        await connection.query(`create table bench_authors (
            id bigint unsigned auto_increment primary key,
            username varchar(255) not null,
            created_at timestamp null,
            updated_at timestamp null
        )`)
        await connection.query(`create table bench_chirps (
            id bigint unsigned auto_increment primary key,
            text varchar(255) not null,
            author_id bigint unsigned not null,
            created_at timestamp null,
            updated_at timestamp null,
            foreign key (author_id) references bench_authors (id)
        )`)
        const at = '2026-01-01 00:00:00'
        for (let id = 1; id <= 10; id++) {
            await connection.query('insert into bench_authors (id, username, created_at, updated_at) values (?, ?, ?, ?)', [
                id,
                `author${id}`,
                at,
                at,
            ])
        }
        for (let id = 1; id <= 200; id++) {
            await connection.query('insert into bench_chirps (id, text, author_id, created_at, updated_at) values (?, ?, ?, ?, ?)', [
                id,
                `Chirp ${id}`,
                ((id - 1) % 10) + 1,
                at,
                at,
            ])
        }
    } finally {
        await connection.end()
    }
}

async function dropChirps(connection: mysql.Connection): Promise<void> {
    await connection.query('drop table if exists bench_chirps')
    await connection.query('drop table if exists bench_authors')
}

export async function unseedChirps(url: string): Promise<void> {
    const connection = await mysql.createConnection(url)
    try {
        await dropChirps(connection)
    } finally {
        await connection.end()
    }
}
