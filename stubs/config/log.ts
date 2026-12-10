import { defineConfig } from 'mimarjs'

// Where log records go, from which level, and which values they hide.
//
// Each setting is read from the environment variable it names, with its default after it. Change a default here, or
// set a value in code, such as one no variable can hold; a setting this file leaves out keeps the framework's value.
// `npx mimar config:show log` prints the values in use, and `npx mimar docs logging` is the guide.
export default defineConfig('log', (log, env) => {
    const local = env.string('APP_ENV', 'production') === 'local'

    log.channels = [...env.list('LOG_CHANNEL', ['stderr'])]
    // Each channel logs from this level, or from its own: LOG_<CHANNEL>_LEVEL, such as LOG_DAILY_LEVEL=warning.
    log.level = env.enum('LOG_LEVEL', ['debug', 'info', 'notice', 'warning', 'error', 'critical'], local ? 'debug' : 'info')
    log.format = env.enum('LOG_FORMAT', ['json', 'text'], local ? 'text' : 'json')
    // How many days of the daily channel's files are kept.
    log.dailyDays = env.number('LOG_DAILY_DAYS', 14)
    log.slowQuery = env.duration('LOG_SLOW_QUERY', '1s')

    // The keys whose values are replaced by [redacted] in every log record, at any depth.
    log.redact = ['password', 'passwordConfirmation', 'token', 'secret', 'authorization', 'cookie', ...env.list('LOG_REDACT')]
})
