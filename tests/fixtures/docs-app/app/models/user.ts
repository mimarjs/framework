import { belongsToMany, column, hasMany, hasManyThrough, hasOne, Model } from 'mimarjs/model'
import { Order, Profile, Role } from 'app/models/blog'
import { Comment } from 'app/models/comment'
import { Post } from 'app/models/post'

/** The application's users: the auth guides' columns, and a relationship of every kind for the models guides. */
export class User extends Model('users', {
    id: column.id(),
    name: column.string(),
    email: column.string(),
    emailVerifiedAt: column.timestamp().nullable(),
    // Nullable: a user who signed up with social login has no password.
    password: column.password().nullable(),
    rememberToken: column.string().nullable().hidden(),
    admin: column.boolean().default(),
    provider: column.string().nullable(),
    providerId: column.string().nullable(),
    ...column.timestamps(),
}) {
    override relations() {
        return {
            posts: hasMany(() => Post, { foreignKey: 'userId' }),
            writtenPosts: hasMany(() => Post, { foreignKey: 'editorId', localKey: 'id' }),
            orders: hasMany(() => Order),
            profile: hasOne(() => Profile),
            latestOrder: hasOne(() => Order, { ofMany: 'latest' }),
            largestOrder: hasOne(() => Order, { ofMany: { max: 'total' } }),
            roles: belongsToMany(() => Role, { pivot: { table: 'role_user', foreignKey: 'user_id', relatedKey: 'role_id' } }),
            comments: hasManyThrough(() => Comment, 'posts.comments'),
        }
    }

    isAdmin(): boolean {
        return this.admin
    }

    hasVerifiedEmail(): boolean {
        return this.emailVerifiedAt !== null
    }
}

declare module 'mimarjs' {
    interface Register {
        user: User
    }
}
