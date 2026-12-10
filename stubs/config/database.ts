import { defineConfig } from 'mimarjs'

// The database connections, and the one used when none is named.
//
// Each setting is read from the environment variable it names, with its default after it. Change a default here, or
// set a value in code, such as one no variable can hold; a setting this file leaves out keeps the framework's value.
// `npx mimar config:show database` prints the values in use, and `npx mimar docs database` is the guide.
export default defineConfig('database', (database, env) => {
    database.default = 'default'

    // DATABASE_URL can name the driver, host, database and user at once. The driver is its scheme when DB_CONNECTION
    // is not set, and a host, port, database or user left unset is the driver's default. SSL left unset is prefer for
    // a remote host, and disable for this machine.
    database.connections.default = {
        driver: env.string('DB_CONNECTION', 'sqlite'),
        url: env.string('DATABASE_URL'),
        host: env.string('DB_HOST'),
        port: env.number('DB_PORT'),
        database: env.string('DB_DATABASE'),
        username: env.string('DB_USERNAME'),
        password: env.string('DB_PASSWORD'),
        poolMax: env.number('DB_POOL_MAX', 10),
        poolTimeout: env.duration('DB_POOL_TIMEOUT', '10s'),
        statementTimeout: env.duration('DB_STATEMENT_TIMEOUT', '30s'),
        ssl: env.has('DB_SSL') ? env.enum('DB_SSL', ['prefer', 'require', 'verify-full', 'disable'], 'prefer') : undefined,
    }

    // A second connection, used with db.connection('analytics'):
    // database.connections.analytics = { url: env.required('ANALYTICS_DATABASE_URL') }
})
