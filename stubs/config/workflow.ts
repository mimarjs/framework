import { defineConfig } from 'mimarjs'

// Where durable workflow runs are kept.
//
// Each setting is read from the environment variable it names, with its default after it. Change a default here, or
// set a value in code, such as one no variable can hold; a setting this file leaves out keeps the framework's value.
// `npx mimar config:show workflow` prints the values in use, and `npx mimar docs workflows` is the guide.
export default defineConfig('workflow', (workflow, env) => {
    // Runs go to the database once the application names one, and stay in memory before that and in tests.
    const database =
        env.string('APP_ENV', 'production') !== 'testing' && (env.has('DATABASE_URL') || env.has('DB_CONNECTION') || env.has('DB_DATABASE'))
    workflow.store = env.string('WORKFLOW_STORE', database ? 'database' : 'memory')

    // The database connection: null is the default one.
    workflow.connection = env.string('DB_WORKFLOW_CONNECTION') ?? null
})
