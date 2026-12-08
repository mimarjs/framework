import { defineMigration, schema } from 'mimarjs/schema'

export default defineMigration(async () => {
    await schema.create('billing_invoices', (table) => {
        table.id()
        table.string('number')
        table.integer('amount')
    })
})
