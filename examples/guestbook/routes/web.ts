import { throttle } from 'mimar/http'
import type { Router } from 'mimar/routing'
import * as guestbook from 'app/http/handlers/guestbook'

export default (route: Router) => {
    route.get('/', guestbook.index)
    route.post('/', guestbook.store).middleware(throttle({ perMinute: 10, by: 'ip' }))
    route.get('/entries/{entry}/photo', guestbook.photo)
}
