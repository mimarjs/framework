import { defineConfig } from 'mimarjs'

// The connections events are broadcast through, and where broadcasts are queued.
//
// Each setting is read from the environment variable it names, with its default after it. Change a default here, or
// set a value in code, such as one no variable can hold; a setting this file leaves out keeps the framework's value.
// `npx mimar config:show broadcasting` prints the values in use, and `npx mimar docs broadcasting` is the guide.
export default defineConfig('broadcasting', (broadcasting, env) => {
    broadcasting.connection = env.string('BROADCAST_CONNECTION', 'null')

    broadcasting.connections.reverb = {
        driver: 'reverb',
        appId: env.string('REVERB_APP_ID') || null,
        key: env.string('REVERB_APP_KEY') || null,
        secret: env.string('REVERB_APP_SECRET') || null,
        host: env.string('REVERB_HOST', 'localhost'),
        port: env.number('REVERB_PORT', 8080),
        scheme: env.string('REVERB_SCHEME', 'http'),
    }
    broadcasting.connections.pusher = {
        driver: 'pusher',
        appId: env.string('PUSHER_APP_ID') || null,
        key: env.string('PUSHER_APP_KEY') || null,
        secret: env.string('PUSHER_APP_SECRET') || null,
        cluster: env.string('PUSHER_APP_CLUSTER', 'mt1'),
        host: env.string('PUSHER_HOST') || null,
        port: env.number('PUSHER_PORT', 443),
        scheme: env.string('PUSHER_SCHEME', 'https'),
    }
    broadcasting.connections.log = { driver: 'log' }
    broadcasting.connections.null = { driver: 'null' }

    // Where queued broadcasts go: null is the default queue connection, and that connection's queue.
    broadcasting.queue = { connection: env.string('BROADCAST_QUEUE_CONNECTION') || null, name: env.string('BROADCAST_QUEUE') || null }
})
