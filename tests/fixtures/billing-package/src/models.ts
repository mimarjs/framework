import { column, Model } from 'mimarjs/model'

export class Invoice extends Model('billing_invoices', {
    id: column.id(),
    number: column.string(),
    amount: column.integer(),
}) {}
