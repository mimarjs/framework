import { defineConfig } from 'mimarjs'

/** The package's own configuration section, read with config(billingConfig). */
export const billingConfig = defineConfig((env) => ({
    key: env.string('BILLING_KEY', ''),
    currency: env.enum('BILLING_CURRENCY', ['usd', 'eur'], 'usd'),
}))
