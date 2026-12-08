import { defineMigration, schema } from 'mimarjs/schema'

export default defineMigration(async () => {
    await schema.create('shop_orders', (table) => {
        table.id()
    })
})
