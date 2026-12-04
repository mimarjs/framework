import { application, defineProvider } from 'mimar'
import { Guestbook } from 'app/services/guestbook'

export const AppServiceProvider = defineProvider({
    name: 'app',

    register(app) {
        app.singleton(Guestbook, () => new Guestbook(application().path('storage', 'app', 'photos')))
        app.head().defaults({ titleTemplate: '%s · Guestbook', og: { siteName: 'Guestbook' } })
    },
})
