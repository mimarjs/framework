import { defineConfig } from 'mimarjs'
import { slug } from 'mimarjs/str'

// The queue connections jobs go to, how long they may run, and where failed jobs and batches are recorded.
//
// Each setting is read from the environment variable it names, with its default after it. Change a default here, or
// set a value in code, such as one no variable can hold; a setting this file leaves out keeps the framework's value.
// `npx mimar config:show queue` prints the values in use, and `npx mimar docs queues` is the guide.
export default defineConfig('queue', (queue, env) => {
    // Jobs go to the database once the application names one, and run inline before that and in tests.
    const database =
        env.string('APP_ENV', 'production') !== 'testing' && (env.has('DATABASE_URL') || env.has('DB_CONNECTION') || env.has('DB_DATABASE'))
    queue.default = env.string('QUEUE_CONNECTION', database ? 'database' : 'sync')

    // A connection of null is the default database connection.
    queue.connections.sync = { driver: 'sync', queue: 'default' }
    queue.connections.database = {
        driver: 'database',
        queue: 'default',
        connection: env.string('DB_QUEUE_CONNECTION') ?? null,
        table: env.string('DB_QUEUE_TABLE', 'jobs'),
    }
    queue.connections.redis = {
        driver: 'redis',
        queue: env.string('REDIS_QUEUE', 'default'),
        connection: env.string('REDIS_QUEUE_CONNECTION', 'default'),
        prefix: `${slug(env.string('APP_NAME', 'Mimar')) || 'mimar'}-queues:`,
        // How long a worker waits on Redis for a job, or null to poll.
        blockFor: env.has('REDIS_QUEUE_BLOCK_FOR') ? env.duration('REDIS_QUEUE_BLOCK_FOR', '0s') : null,
    }
    queue.connections.sqs = {
        driver: 'sqs',
        queue: env.string('SQS_QUEUE', 'default'),
        prefix: env.string('SQS_PREFIX', ''),
        suffix: env.string('SQS_SUFFIX', ''),
        wait: env.duration('SQS_WAIT', '20s'),
        region: env.string('AWS_DEFAULT_REGION', 'us-east-1'),
        key: env.string('AWS_ACCESS_KEY_ID') || null,
        secret: env.string('AWS_SECRET_ACCESS_KEY') || null,
        token: env.string('AWS_SESSION_TOKEN') || null,
    }
    queue.connections.null = { driver: 'null', queue: 'default' }

    // How long a job may run before it is taken to be lost and tried again: more than any job's timeout plus the
    // grace, which is how long after its timeout a job may still run before its worker stops.
    queue.retryAfter = env.duration('QUEUE_RETRY_AFTER', '90s')
    queue.timeoutGrace = env.duration('QUEUE_TIMEOUT_GRACE', '10s')

    // Where failed jobs and batches are recorded.
    queue.failed = { connection: env.string('DB_QUEUE_CONNECTION') ?? null, table: env.string('QUEUE_FAILED_TABLE', 'failed_jobs') }
    queue.batches = { connection: env.string('DB_QUEUE_CONNECTION') ?? null, table: 'job_batches' }
})
