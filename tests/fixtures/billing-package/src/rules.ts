// The package's validation rule. The provider registers it by name, and this declaration lets an application's
// inputs use it: v.string().rule('invoiceNumber').
import type { CustomRule } from 'mimarjs/validation'

declare module 'mimarjs/validation' {
    interface CustomRules {
        /** A number of the billing gateway's invoices: INV- and digits. */
        invoiceNumber: string
    }
}

export const invoiceNumber: CustomRule<string> = {
    message: 'The :attribute field must be an invoice number.',
    passes: (value) => /^INV-\d+$/.test(value),
}
