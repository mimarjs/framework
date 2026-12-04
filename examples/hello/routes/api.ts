import type { Router } from 'mimar/routing'
import { requireApiKey } from 'app/http/middleware/require-api-key'
import * as clock from 'app/http/handlers/clock'
import * as greetings from 'app/http/handlers/greetings'

export default (route: Router) => {
    route.get('/greetings', greetings.index)
    route.get('/greetings/{greeting}', greetings.show)
    route.get('/time', clock.show)

    route.group({ middleware: [requireApiKey()] }, (route) => {
        route.post('/greetings', greetings.store)
        route.delete('/greetings/{greeting}', greetings.destroy)
    })
}
