// The hand-written baseline for the database-request benchmark: node:http and a `pg` pool of the framework's default
// size, answering GET /api/posts with the same two queries and the same JSON as ./app.ts. Prints `listening <port>`.
//
//   DATABASE_URL=postgres://… node database/bare.ts
import { createServer } from 'node:http'
import pg from 'pg'

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 10 })

interface PostRow {
    id: number
    user_id: number
    title: string
    body: string
    published_at: Date | null
    created_at: Date
    updated_at: Date
}

interface UserRow {
    id: number
    name: string
    email: string
    created_at: Date
    updated_at: Date
}

async function posts(): Promise<string> {
    const { rows } = await pool.query<PostRow>(
        'select id, user_id, title, body, published_at, created_at, updated_at from bench_posts order by created_at desc limit 20',
    )
    const ids = [...new Set(rows.map((row) => row.user_id))]
    const users = await pool.query<UserRow>('select id, name, email, created_at, updated_at from bench_users where id = any($1)', [ids])
    const authors = new Map(
        users.rows.map((user) => [
            user.id,
            { id: user.id, name: user.name, email: user.email, createdAt: user.created_at, updatedAt: user.updated_at },
        ]),
    )
    const data = rows.map((row) => ({
        id: row.id,
        userId: row.user_id,
        title: row.title,
        body: row.body,
        publishedAt: row.published_at,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        author: authors.get(row.user_id) ?? null,
    }))
    return JSON.stringify({ data })
}

const server = createServer((request, response) => {
    if (request.url !== '/api/posts') {
        response.writeHead(404).end()
        return
    }
    posts().then(
        (body) => {
            response.writeHead(200, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) })
            response.end(body)
        },
        (error: unknown) => {
            console.error(error)
            response.writeHead(500).end()
        },
    )
})
server.keepAliveTimeout = 65_000
server.listen(0, '127.0.0.1', () => {
    const address = server.address()
    console.log(`listening ${typeof address === 'object' && address ? address.port : 0}`)
})
// The benchmark stops it between runs; nothing needs finishing.
process.on('SIGTERM', () => process.exit(0))
