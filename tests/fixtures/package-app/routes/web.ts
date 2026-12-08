import type { Router } from 'mimarjs/routing'
import { route as link } from 'mimarjs/routing'
import { json } from 'mimarjs/http'
import { portal } from '../../billing-package/src/index.ts'

export default (route: Router) => {
    route.get('/', async () => json({ portal: link(portal) }))
}
