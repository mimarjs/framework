import { defineConfig } from 'mimarjs'

// Runs after the providers' config hooks, so it has the last word over the billing package's default.
export default defineConfig('session', (session) => {
    session.cookie = 'shop_session'
})
