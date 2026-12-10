import { column, hasMany, Model } from 'mimarjs/model'
import { Post } from 'app/models/post'

/** The user model the auth guides use. */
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
        return { posts: hasMany(() => Post) }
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
