// The application the guides' samples import as `app/bootstrap/app`, set up as a new application's is.
import { Application } from 'mimarjs'
import { HandleInertiaRequests } from 'app/http/middleware/handle-inertia-requests'
import { User } from 'app/models/user'

export const app = Application.configure({ basePath: `${import.meta.dirname}/..` })
    .withAuth((auth) => {
        auth.session(User)
    })
    .withRouting((routing) => {
        routing.health('/up')
    })
    .withMiddleware((middleware) => {
        middleware.web.append(HandleInertiaRequests)
    })
    .create()
