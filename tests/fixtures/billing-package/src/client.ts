import { config } from 'mimarjs'
import { billingConfig } from './config.ts'

/** Thrown when the gateway declines a charge; the provider renders it as 402. */
export class PaymentDeclinedError extends Error {}

/** The service the package binds: the application resolves it with resolve(BillingClient). */
export class BillingClient {
    readonly key: string
    readonly currency: string
    readonly charges: { customer: number; amount: number }[] = []

    constructor(key: string, currency: string) {
        this.key = key
        this.currency = currency
    }

    static fromConfig(): BillingClient {
        const settings = config(billingConfig)
        return new BillingClient(settings.key, settings.currency)
    }

    charge(customer: number, amount: number): void {
        if (amount <= 0) throw new PaymentDeclinedError(`A charge of ${amount} was declined.`)
        this.charges.push({ customer, amount })
    }
}
