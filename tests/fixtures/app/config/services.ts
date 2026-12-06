import { defineConfig } from 'mimarjs'

export const services = defineConfig((env) => ({
    greeting: env.string('GREETING', 'Hello'),
}))
