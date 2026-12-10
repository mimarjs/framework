import { defineConfig } from 'mimarjs'

// The mailers messages go through, and who sends them.
//
// Each setting is read from the environment variable it names, with its default after it. Change a default here, or
// set a value in code, such as one no variable can hold; a setting this file leaves out keeps the framework's value.
// `npx mimar config:show mail` prints the values in use, and `npx mimar docs mail` is the guide.
export default defineConfig('mail', (mail, env) => {
    mail.mailer = env.string('MAIL_MAILER', env.string('APP_ENV', 'production') === 'testing' ? 'array' : 'log')

    mail.mailers.smtp = {
        transport: 'smtp',
        url: env.string('MAIL_URL') || null,
        scheme: env.string('MAIL_SCHEME') || null,
        host: env.string('MAIL_HOST', '127.0.0.1'),
        port: env.number('MAIL_PORT', 2525),
        username: env.string('MAIL_USERNAME') || null,
        password: env.string('MAIL_PASSWORD') || null,
        localDomain: env.string('MAIL_EHLO_DOMAIN') || null,
        timeout: env.duration('MAIL_TIMEOUT', '30 seconds'),
    }
    mail.mailers.resend = { transport: 'resend', key: env.string('RESEND_API_KEY') || null }
    mail.mailers.ses = {
        transport: 'ses',
        key: env.string('AWS_ACCESS_KEY_ID') || null,
        secret: env.string('AWS_SECRET_ACCESS_KEY') || null,
        token: env.string('AWS_SESSION_TOKEN') || null,
        region: env.string('AWS_DEFAULT_REGION', 'us-east-1'),
        configurationSet: env.string('SES_CONFIGURATION_SET') || null,
    }
    // Tries these mailers in turn until one sends the message.
    mail.mailers.failover = { transport: 'failover', mailers: [...env.list('MAIL_FAILOVER', ['smtp', 'log'])] }
    mail.mailers.log = { transport: 'log' }
    mail.mailers.array = { transport: 'array' }

    // A second mailer, used with mail.mailer('marketing'):
    // mail.mailers.marketing = {
    //     transport: 'smtp',
    //     host: env.string('MARKETING_MAIL_HOST', '127.0.0.1'),
    //     port: env.number('MARKETING_MAIL_PORT', 587),
    // }

    mail.from = {
        address: env.string('MAIL_FROM_ADDRESS', 'hello@example.com'),
        name: env.string('MAIL_FROM_NAME', env.string('APP_NAME', 'Mimar')),
    }

    // Every message goes to this address instead, when it is set.
    mail.alwaysTo = env.string('MAIL_ALWAYS_TO') ?? null

    // Where queued messages go: null is the default queue connection, and that connection's queue.
    mail.queue = { connection: env.string('MAIL_QUEUE_CONNECTION') || null, name: env.string('MAIL_QUEUE') || null }
})
