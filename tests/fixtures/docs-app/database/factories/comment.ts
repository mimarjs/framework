import { defineFactory } from 'mimarjs/factory'
import { Comment } from 'app/models/comment'

export const comments = defineFactory(Comment, (fake) => ({
    body: fake.sentence(8),
}))
