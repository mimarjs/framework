// The application for the database-request benchmark: a post list through the full stack (the global middleware,
// routing, a model query with one relationship eager-loaded, the rows' JSON). Started as a child process by
// ../run.ts, with DATABASE_URL pointing at a PostgreSQL database that ./seed.ts filled:
//
//   node --conditions=mimar-source database/app.ts serve --port=0
import { Application } from 'mimarjs'
import { json } from 'mimarjs/http'
import { belongsTo, column, Model } from 'mimarjs/model'
import type { Router } from 'mimarjs/routing'

class User extends Model('bench_users', {
    id: column.id(),
    name: column.string(),
    email: column.string(),
    ...column.timestamps(),
}) {}

class Post extends Model('bench_posts', {
    id: column.id(),
    userId: column.foreignId(),
    title: column.string(),
    body: column.text(),
    publishedAt: column.timestamp().nullable(),
    ...column.timestamps(),
}) {
    override relations() {
        return { author: belongsTo(() => User, { foreignKey: 'userId' }) }
    }
}

function api(route: Router) {
    route.get('/posts', async () => json({ data: await Post.query().with('author').latest().limit(20).get() }))
}

await Application.configure({ basePath: import.meta.dirname })
    .withRouting((routing) => {
        routing.api(api).health('/up')
    })
    .create()
    .run()
