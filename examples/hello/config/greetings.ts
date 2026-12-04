import { defineConfig } from 'mimar'

export const greetings = defineConfig((env) => ({
    /** The word every greeting starts with. */
    salutation: env.string('GREETING_SALUTATION', 'Hello'),
    /** The most greetings the store keeps. */
    capacity: env.number('GREETING_CAPACITY', 100),
    /** The key a client sends in X-Api-Key to add or remove greetings. */
    apiKey: env.string('GREETING_API_KEY', 'local-key'),
}))
