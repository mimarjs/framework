import { Application } from 'mimarjs'
import web from './routes/web.ts'

/** The fixture's setup, so a test can add to it before creating the application. */
export const setup = Application.configure({ basePath: import.meta.dirname }).withRouting((routing) => {
    routing.web(web).health('/up')
})

export const app = setup.create()
