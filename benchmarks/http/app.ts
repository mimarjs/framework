// The application for the request-overhead benchmark: one API route through the full stack (a provider, the container,
// the global middleware, routing), answering with the same small JSON body as a bare node:http server would.
// Started as a child process by ../run.ts:
//
//   node --conditions=mimar-source http/app.ts serve --port=0
import { Application, defineProvider, resolve } from 'mimarjs'
import { json } from 'mimarjs/http'
import type { Router } from 'mimarjs/routing'

class GreetingStore {
    readonly greetings: { id: number; message: string }[] = []
}

const AppServiceProvider = defineProvider({
    name: 'app',

    register(app) {
        app.singleton(GreetingStore, () => new GreetingStore())
    },
})

function api(route: Router) {
    route.get('/greetings', () => json({ data: resolve(GreetingStore).greetings }))
}

await Application.configure({ basePath: import.meta.dirname })
    .withRouting((routing) => {
        routing.api(api).health('/up')
    })
    .withProviders([AppServiceProvider])
    .create()
    .run()
