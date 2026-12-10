import { defineConfig } from 'mimarjs'

// The application's name, environment, key, URL, time zone and locale.
//
// Each setting is read from the environment variable it names, with its default after it. Change a default here, or
// set a value in code, such as one no variable can hold; a setting this file leaves out keeps the framework's value.
// `npx mimar config:show app` prints the values in use, and `npx mimar docs configuration` is the guide.
export default defineConfig('app', (app, env) => {
    app.name = env.string('APP_NAME', 'Mimar')
    app.environment = env.string('APP_ENV', 'production')

    // The key that encrypts and signs, which `npx mimar key:generate` writes into .env. Previous keys still decrypt
    // and verify what they encrypted and signed, so a key can be rotated.
    app.key = env.string('APP_KEY', '')
    app.previousKeys = [...env.list('APP_PREVIOUS_KEYS')]

    // Error pages show the stack trace. APP_DEBUG=true is refused in production unless APP_DEBUG_FORCE=true.
    app.debug = env.boolean('APP_DEBUG', false)

    app.url = env.string('APP_URL', 'http://localhost:8000')
    app.assetUrl = env.string('ASSET_URL') ?? null
    app.timeZone = env.string('APP_TIMEZONE', 'UTC')
    app.locale = env.string('APP_LOCALE', 'en')
})
