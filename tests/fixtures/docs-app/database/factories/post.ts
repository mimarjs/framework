import { defineFactory } from 'mimarjs/factory'
import { Post } from 'app/models/post'

export const posts = defineFactory(Post, (fake) => ({
    title: fake.sentence(4),
    slug: fake.unique.slug(),
    body: fake.paragraphs(2),
    publishedAt: fake.past('1 year'),
}))
