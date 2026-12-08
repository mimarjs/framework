import { defineMigration, schema } from 'mimarjs/schema'

export default defineMigration(async () => {
    await schema.create('shop_users', (table) => {
        table.id()
    })
})
