import { defineConfig } from 'mimarjs'

// Where feature flag values are kept.
//
// Each setting is read from the environment variable it names, with its default after it. Change a default here, or
// set a value in code, such as one no variable can hold; a setting this file leaves out keeps the framework's value.
// `npx mimar config:show feature` prints the values in use, and `npx mimar docs feature-flags` is the guide.
export default defineConfig('feature', (feature, env) => {
    // Values go to the database once the application names one, and stay in memory before that and in tests.
    const database =
        env.string('APP_ENV', 'production') !== 'testing' && (env.has('DATABASE_URL') || env.has('DB_CONNECTION') || env.has('DB_DATABASE'))
    feature.store = env.string('FEATURE_STORE', database ? 'database' : 'memory')

    // The database connection (null is the default one) and table.
    feature.connection = env.string('DB_FEATURE_CONNECTION') ?? null
    feature.table = env.string('DB_FEATURE_TABLE', 'features')
})
