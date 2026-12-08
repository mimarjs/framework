import { Application } from 'mimarjs'
import { billing } from '../billing-package/src/index.ts'
import { AppServiceProvider } from './app/providers/app-service-provider.ts'
import web from './routes/web.ts'

/** An application with the billing package installed: the package first, the application's own provider last. */
export const setup = Application.configure({ basePath: import.meta.dirname })
    .withRouting((routing) => {
        routing.web(web).health('/up')
    })
    .withProviders([billing(), AppServiceProvider])

export const app = setup.create()
