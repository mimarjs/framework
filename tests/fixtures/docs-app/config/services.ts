// The application's own settings for other services, as configuration.md shows them.
import { defineConfig } from 'mimarjs'

export const services = defineConfig((env) => ({
    stripe: {
        key: env.required('STRIPE_KEY'),
        timeout: env.duration('STRIPE_TIMEOUT', '10s'),
    },
}))
