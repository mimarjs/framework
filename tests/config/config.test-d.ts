import { assertType } from '../../src/support/index.ts'
import { config, defineConfig } from '../../src/config/config.ts'

const services = defineConfig((env) => ({ stripe: { key: env.required('STRIPE_KEY'), timeout: env.duration('STRIPE_TIMEOUT', '10s') } }))

export function reads() {
    assertType<string>(config(services).stripe.key)
    assertType<Temporal.Duration>(config(services).stripe.timeout)
    assertType<number>(config().server.port)
    // @ts-expect-error — configuration is read-only after boot
    config(services).stripe.key = 'changed'
    // @ts-expect-error — no such framework setting
    config().server.colour
}

defineConfig('server', (server, env) => {
    server.port = env.number('PORT', 3000)
})
// @ts-expect-error — the section name is checked against the framework's sections
defineConfig('sever', () => {})
defineConfig('log', (log) => {
    // @ts-expect-error — the section's own types apply
    log.level = 'loud'
})

defineConfig('services', (services, env) => {
    services.github.redirect = '/login/github/callback'
    services.keycloak = { clientId: env.string('KEYCLOAK_CLIENT_ID') || null, clientSecret: null, redirect: null }
    // @ts-expect-error — a provider's client takes its ID, secret and callback
    services.bitbucket = { key: 'x' }
})
