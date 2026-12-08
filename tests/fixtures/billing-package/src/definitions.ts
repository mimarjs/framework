// One of each definition a provider adds with app.add(). Names start with the package's, so they cannot collide.
import { resolve } from 'mimarjs'
import { defineCommand } from 'mimarjs/console'
import { defineEvent, listen } from 'mimarjs/events'
import { defineSeeder } from 'mimarjs/factory'
import { defineFeature } from 'mimarjs/feature'
import { defineJob } from 'mimarjs/queue'
import { defineSchedule } from 'mimarjs/schedule'
import { tick } from 'mimarjs/task'
import { defineWorkflow } from 'mimarjs/workflow'
import { BillingClient } from './client.ts'

export const chargeCustomer = defineJob({
    name: 'billing.charge',
    handle(payload: { customer: number; amount: number }) {
        resolve(BillingClient).charge(payload.customer, payload.amount)
    },
})

export const invoicePaid = defineEvent<{ invoice: string }>('billing.invoice-paid')

export const recordPayment = listen(invoicePaid, ({ invoice }) => {
    resolve(BillingClient).charges.push({ customer: 0, amount: invoice.length })
})

export const syncInvoices = defineCommand({
    name: 'billing:sync',
    description: 'Fetch the invoices the gateway has made.',
    run: ({ io }) => io.line(`Synced invoices in ${resolve(BillingClient).currency}.`),
})

export const renewSubscriptions = defineWorkflow('billing.renew', async (run, input: { customer: number }) => {
    await run.step('charge', () => resolve(BillingClient).charge(input.customer, 100))
})

export const invoicePdfs = defineFeature('billing.invoice-pdfs', () => false)

export const seedPlans = defineSeeder('billing.plans', () => {})

export const flushUsage = tick('billing.flush-usage', '1m', () => {})

export const billingSchedule = defineSchedule((schedule) => {
    schedule.command(syncInvoices).daily()
})
