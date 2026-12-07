// The application of Laravel's public framework benchmark (github.com/laravel/laravel-framework-benchmarking-2026),
// written for Mimar: a chirp feed of 50 a page, newest first, with each chirp's author, and one chirp with its author.
// Started as a child process by ../run.ts, with DATABASE_URL pointing at a MySQL database that ./seed.ts filled:
//
//   node benchmarks/laravel/app.ts serve --port=0
import { Application } from 'mimarjs'
import { type HttpRequest, json } from 'mimarjs/http'
import { belongsTo, column, Model } from 'mimarjs/model'
import type { Router } from 'mimarjs/routing'

class Author extends Model('bench_authors', {
    id: column.id(),
    username: column.string(),
    ...column.timestamps(),
}) {}

class Chirp extends Model('bench_chirps', {
    id: column.id(),
    text: column.string(),
    authorId: column.foreignId(),
    ...column.timestamps(),
}) {
    override relations() {
        return { author: belongsTo(() => Author) }
    }
}

async function index() {
    return json(await Chirp.query().with('author').orderByDesc('id').paginate(50))
}

async function show(request: HttpRequest<{ chirp: string }>) {
    return json(await Chirp.query().with('author').findOrFail(request.paramInt('chirp')))
}

function api(route: Router) {
    route.group({ prefix: '/v1' }, (route) => {
        route.get('/chirps', index)
        route.get('/chirps/{chirp}', show)
    })
}

await Application.configure({ basePath: import.meta.dirname })
    .withRouting((routing) => {
        routing.api(api).health('/up')
    })
    .create()
    .run()
