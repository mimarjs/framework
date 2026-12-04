import { Application } from 'mimar'
import { AppServiceProvider } from 'app/providers/app-service-provider'
import api from 'app/routes/api'

export const app = Application.configure({ basePath: `${import.meta.dirname}/..` })
    .withRouting((routing) => {
        routing.api(api).health('/up')
    })
    .withProviders([AppServiceProvider])
    .create()
