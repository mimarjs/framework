import { defineFactory } from 'mimarjs/factory'
import { Tag } from 'app/models/blog'

export const tags = defineFactory(Tag, (fake) => ({
    name: fake.word(),
}))
