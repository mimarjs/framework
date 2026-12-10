import { column, Model } from 'mimarjs/model'

// The models the relationships guide uses beside users, posts and comments, which are the application's own.
export { Comment } from 'app/models/comment'
export { Post } from 'app/models/post'
export { User } from 'app/models/user'

export class Profile extends Model('profiles', {
    id: column.id(),
    userId: column.foreignId(),
    bio: column.text(),
}) {}

export class Order extends Model('orders', {
    id: column.id(),
    userId: column.foreignId(),
    total: column.integer(),
    ...column.timestamps(),
}) {}

export class Role extends Model('roles', { id: column.id(), name: column.string() }) {}

export class Tag extends Model('tags', { id: column.id(), name: column.string() }) {}
