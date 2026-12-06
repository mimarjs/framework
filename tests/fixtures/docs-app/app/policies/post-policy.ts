import { allowGuests, definePolicy, deny, denyAsNotFound } from 'mimarjs/auth'
import type { Post } from 'app/models/post'
import type { User } from 'app/models/user'

export const PostPolicy = definePolicy({
    before(user: User, ability) {
        if (user.isAdmin() && ability !== 'delete') return true
    },
    view: allowGuests((user, post: Post) => post.isPublished() || user?.id === post.userId || denyAsNotFound()),
    create: (user: User) => user.hasVerifiedEmail(),
    update: (user: User, post: Post) => user.id === post.userId || denyAsNotFound(),
    delete: (user: User, post: Post) => user.id === post.userId || deny('Only the author can delete a post.'),
})
