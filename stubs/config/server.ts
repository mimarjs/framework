import { defineConfig } from 'mimarjs'

// Where `mimar serve` listens, how many processes it runs, and which proxies it trusts.
//
// Each setting is read from the environment variable it names, with its default after it. Change a default here, or
// set a value in code, such as one no variable can hold; a setting this file leaves out keeps the framework's value.
// `npx mimar config:show server` prints the values in use, and `npx mimar docs deployment` is the guide.
export default defineConfig('server', (server, env) => {
    server.host = env.string('SERVER_HOST', '127.0.0.1')
    server.port = env.number('SERVER_PORT', 8000)

    // How long requests in progress may take to finish when the server stops.
    server.shutdownTimeout = env.duration('SERVER_SHUTDOWN_TIMEOUT', '20s')

    // How many processes serve requests: a number, or auto for one per CPU core.
    const workers = env.string('SERVER_WORKERS', '1')
    server.workers = workers === 'auto' ? 'auto' : Number(workers)

    // Addresses or CIDR ranges whose X-Forwarded-* headers are trusted; * trusts every peer.
    server.trustedProxies = [...env.list('TRUSTED_PROXIES')]
})
