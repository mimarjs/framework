// Stands in for the `.mimar/routes.ts` that `mimar types` writes in an application, so the guides' browser samples
// can import `app/generated/routes`. Its shape is what the generator writes: `clientRoute<typeof handler, method>(...)`.
import { clientRoute } from 'mimarjs/client'
import type * as articles from 'app/http/handlers/articles'

export const routes = {
    posts: {
        index: clientRoute<typeof articles.index, 'get'>('get', '/posts'),
        show: clientRoute<typeof articles.show, 'get'>('get', '/posts/{post}'),
        store: clientRoute<typeof articles.store, 'post'>('post', '/posts'),
    },
} as const
