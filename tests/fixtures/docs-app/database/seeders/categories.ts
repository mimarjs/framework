import { defineSeeder } from 'mimarjs/factory'
import { Tag } from 'app/models/blog'

export default defineSeeder('categories', async () => {
    for (const name of ['News', 'Guides', 'Releases']) await Tag.firstOrCreate({ name })
})
