import { defineConfig } from 'mimarjs'

// The WebSocket server of `mimar reverb:start`, and the application it serves.
//
// Each setting is read from the environment variable it names, with its default after it. Change a default here, or
// set a value in code, such as one no variable can hold; a setting this file leaves out keeps the framework's value.
// `npx mimar config:show reverb` prints the values in use, and `npx mimar docs websockets` is the guide.
export default defineConfig('reverb', (reverb, env) => {
    reverb.server = {
        host: env.string('REVERB_SERVER_HOST', '0.0.0.0'),
        port: env.number('REVERB_SERVER_PORT', 8080),
        path: env.string('REVERB_SERVER_PATH', ''),
        // Room for the largest broadcast the application sends: 10 KB of data, escaped, on 100 channels.
        maxRequestSize: env.bytes('REVERB_MAX_REQUEST_SIZE', '64kb'),
        scaling: {
            enabled: env.boolean('REVERB_SCALING_ENABLED', false),
            channel: env.string('REVERB_SCALING_CHANNEL', 'reverb'),
            connection: 'default',
        },
    }

    // The application the server serves, once REVERB_APP_ID is set. Its allowed origins are APP_URL's host unless
    // REVERB_APP_ALLOWED_ORIGINS lists them, and it takes any number of connections unless REVERB_APP_MAX_CONNECTIONS
    // is set.
    reverb.apps = env.has('REVERB_APP_ID')
        ? [
              {
                  id: env.string('REVERB_APP_ID', ''),
                  key: env.string('REVERB_APP_KEY', ''),
                  secret: env.string('REVERB_APP_SECRET', ''),
                  allowedOrigins: [
                      ...env.list('REVERB_APP_ALLOWED_ORIGINS', [
                          URL.parse(env.string('APP_URL', 'http://localhost:8000'))?.hostname || '*',
                      ]),
                  ],
                  pingInterval: env.duration('REVERB_APP_PING_INTERVAL', '60s'),
                  activityTimeout: env.duration('REVERB_APP_ACTIVITY_TIMEOUT', '30s'),
                  maxMessageSize: env.bytes('REVERB_APP_MAX_MESSAGE_SIZE', 10_000),
                  maxConnections: env.has('REVERB_APP_MAX_CONNECTIONS') ? env.number('REVERB_APP_MAX_CONNECTIONS', 0) : null,
                  maxSubscriptions: env.number('REVERB_APP_MAX_SUBSCRIPTIONS', 100),
                  acceptClientEventsFrom: env.enum('REVERB_APP_ACCEPT_CLIENT_EVENTS_FROM', ['members', 'all', 'none'], 'members'),
                  rateLimiting: {
                      enabled: env.boolean('REVERB_APP_RATE_LIMITING_ENABLED', false),
                      maxAttempts: env.number('REVERB_APP_RATE_LIMIT_MAX_ATTEMPTS', 60),
                      decay: Temporal.Duration.from({ seconds: env.number('REVERB_APP_RATE_LIMIT_DECAY_SECONDS', 1) }),
                      terminate: env.boolean('REVERB_APP_RATE_LIMIT_TERMINATE', false),
                  },
              },
          ]
        : []
})
