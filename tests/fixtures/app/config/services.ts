import { defineConfig } from 'mimar'

export const services = defineConfig((env) => ({
    greeting: env.string('GREETING', 'Hello'),
}))
