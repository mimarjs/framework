// An application for `mimar dev`: the tests copy it to a temporary folder, link `mimarjs` and `vite` into it, and run
// `node main.ts dev` there.
import { Application } from 'mimarjs'
import web from './routes/web.ts'

export const app = Application.configure({ basePath: import.meta.dirname })
    .withRouting((routing) => {
        routing.web(web)
    })
    .create()
