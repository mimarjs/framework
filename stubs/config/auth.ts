import { defineConfig } from 'mimarjs'

// How long "remember me", password reset links, email verification links and password confirmations last.
//
// Each setting is read from the environment variable it names, with its default after it. Change a default here, or
// set a value in code, such as one no variable can hold; a setting this file leaves out keeps the framework's value.
// `npx mimar config:show auth` prints the values in use, and `npx mimar docs authentication` is the guide.
export default defineConfig('auth', (auth, env) => {
    auth.rememberLifetime = env.duration('AUTH_REMEMBER_LIFETIME', '400 days')
    auth.resetExpires = env.duration('AUTH_RESET_EXPIRES', '60 minutes')
    auth.verifyExpires = env.duration('AUTH_VERIFY_EXPIRES', '60 minutes')
    auth.passwordTimeout = env.duration('AUTH_PASSWORD_TIMEOUT', '3 hours')
})
