import { defineConfig } from 'mimarjs'

// How much work hashing a password takes.
//
// Each setting is read from the environment variable it names, with its default after it. Change a default here, or
// set a value in code, such as one no variable can hold; a setting this file leaves out keeps the framework's value.
// `npx mimar config:show hash` prints the values in use, and `npx mimar docs hashing` is the guide.
export default defineConfig('hash', (hash, env) => {
    // HASH_COST=low is for tests, and refused in production.
    hash.cost = env.enum('HASH_COST', ['low', 'standard', 'high'], 'standard')
})
