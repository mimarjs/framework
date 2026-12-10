import { defineInstallCommand, defineProvider, type Provider, resolve } from 'mimarjs'
import { check } from 'mimarjs/health'
import { defineMiddleware, json } from 'mimarjs/http'
import { BillingClient, PaymentDeclinedError } from './client.ts'
import { billingConfig } from './config.ts'
import {
    billingSchedule,
    chargeCustomer,
    flushUsage,
    invoicePaid,
    invoicePdfs,
    recordPayment,
    renewSubscriptions,
    seedPlans,
    syncInvoices,
} from './definitions.ts'
import { billingCacheStore } from './drivers.ts'
import { charge, invoicePage, portal, webhook } from './handlers.ts'
import { invoiceNumber } from './rules.ts'
import { type InvoiceView, invoiceView } from './views.ts'

/** Marks every web response, so a test can see the package's middleware ran. */
export const billingHeader = defineMiddleware(
    () => async (request, next) => (await next(request)).header('x-billing', 'on'),
    'billingHeader',
)

/** Copies the package's Inertia pages into the application: npx mimar billing:install. */
export const installBilling = defineInstallCommand({
    name: 'billing:install',
    description: 'Copy the billing pages into resources/js/pages/billing.',
    files: [{ from: new URL('../pages', import.meta.url), to: 'resources/js/pages/billing' }],
    next: 'Link to the portal with route(portal).',
})

export interface BillingOptions {
    /** The view invoices are rendered with. */
    invoiceView?: InvoiceView
}

/** The package's provider, with options: list billing({ … }) in withProviders. */
export function billing(options: BillingOptions = {}): Provider {
    const view = options.invoiceView ?? invoiceView
    return defineProvider({
        name: 'billing',

        config(config) {
            config.add(billingConfig)
            config.session.cookie = 'billing_session' // a framework default the application may change in config/
        },

        register(app) {
            app.singleton(BillingClient, () => BillingClient.fromConfig())
            app.routing()
                .web((route) => {
                    route.get('/billing/portal', portal)
                    route.post('/billing/charge', charge)
                    route.get('/billing/invoice', invoicePage(view))
                })
                .routes((route) => {
                    route.post('/billing/webhook', webhook)
                })
                .assets(new URL('../assets', import.meta.url))
                .health('/up', [check('billing', () => resolve(BillingClient).key !== 'unreachable')])
            app.middleware().web.append(billingHeader())
            app.migrations().add(new URL('../database/migrations', import.meta.url))
            app.add(
                chargeCustomer,
                invoicePaid,
                recordPayment,
                syncInvoices,
                renewSubscriptions,
                invoicePdfs,
                seedPlans,
                flushUsage,
                billingSchedule,
                installBilling,
            )
            app.cache().extend('billing', billingCacheStore)
            app.exceptions().render(PaymentDeclinedError, (error) => json({ message: error.message }, 402))
            app.head().defaults({ meta: [{ name: 'billing', content: 'on' }] })
            app.validation()
                .rule('invoiceNumber', invoiceNumber)
                .messages('fr', { invoiceNumber: 'Le champ :attribute doit être un numéro de facture.' })
            app.about('Billing', { Gateway: 'sandbox' })
        },

        boot(app) {
            if (app.config.app.environment === 'production' && app.resolve(BillingClient).key === '') {
                throw new Error('BILLING_KEY is missing.')
            }
        },
    })
}

/** The provider with its defaults. */
export const BillingServiceProvider = billing()
