import { availableParallelism } from 'node:os'
import { defineConfig } from 'mimarjs'

// Inertia's history encryption and server-side rendering.
//
// Each setting is read from the environment variable it names, with its default after it. Change a default here, or
// set a value in code, such as one no variable can hold; a setting this file leaves out keeps the framework's value.
// `npx mimar config:show inertia` prints the values in use, and `npx mimar docs inertia` is the guide.
export default defineConfig('inertia', (inertia, env) => {
    inertia.encryptHistory = env.boolean('INERTIA_ENCRYPT_HISTORY', false)

    // Server-side rendering, by this many processes: one less than the CPU cores, from 1 to 4.
    inertia.ssr = env.boolean('INERTIA_SSR', false)
    inertia.ssrWorkers = env.number('INERTIA_SSR_WORKERS', Math.max(1, Math.min(4, availableParallelism() - 1)))
    inertia.ssrTimeout = env.duration('INERTIA_SSR_TIMEOUT', '2s')

    // The server bundle. Unset, it is the first of ssr.js, ssr.mjs, app.js and app.mjs in bootstrap/ssr/.
    inertia.ssrBundle = env.string('INERTIA_SSR_BUNDLE') || null
})
