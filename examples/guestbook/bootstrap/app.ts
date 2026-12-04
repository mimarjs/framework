import { Application } from 'mimar'
import { AppServiceProvider } from 'app/providers/app-service-provider'
import web from 'app/routes/web'

export const app = Application.configure({ basePath: `${import.meta.dirname}/..` })
    .withRouting((routing) => {
        routing.web(web).health('/up')
    })
    .withProviders([AppServiceProvider])
    .create()
