import { defineConfig } from 'mimar'

export default defineConfig('server', (server, env) => {
    server.port = env.number('FIXTURE_PORT', 9123)
})
