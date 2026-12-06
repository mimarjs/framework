// An application whose pages are typed from its handlers and link through the generated routes. The tests copy it to
// a temporary folder, add a package.json with the exports map and link `mimarjs`, then generate, type-check and bundle it.
import { Application } from 'mimarjs'
import web from './routes/web.ts'

export const setup = Application.configure({ basePath: import.meta.dirname }).withRouting((routing) => {
    routing.web(web)
})

export const app = setup.create()
