import { auth } from 'mimarjs/auth'
import { inertia } from 'mimarjs/inertia'

export const HandleInertiaRequests = inertia.middleware({
    share: () => ({
        auth: { user: auth.user() },
    }),
})

declare module 'mimarjs' {
    interface Register {
        inertia: typeof HandleInertiaRequests
    }
}
