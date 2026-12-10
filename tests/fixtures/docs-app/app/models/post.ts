import { now } from 'mimarjs'
import { belongsTo, belongsToMany, column, hasMany, Model, type Query } from 'mimarjs/model'
import { Tag } from 'app/models/blog'
import { Comment } from 'app/models/comment'
import { User } from 'app/models/user'

/** The posts of the tutorial and the guides: written by a user, with comments and tags. */
export class Post extends Model('posts', {
    id: column.id(),
    userId: column.foreignId(),
    editorId: column.foreignId().nullable(),
    title: column.string(),
    slug: column.string(),
    body: column.text(),
    votes: column.integer().default(),
    publishedAt: column.timestamp().nullable(),
    ...column.timestamps(),
}) {
    static override routeKey = 'slug'

    override relations() {
        return {
            author: belongsTo(() => User, { foreignKey: 'userId' }),
            user: belongsTo(() => User),
            editor: belongsTo(() => User, { foreignKey: 'editorId' }),
            comments: hasMany(() => Comment),
            approvedComments: hasMany(() => Comment, { scope: (comments) => comments.where('approved', true) }),
            tags: belongsToMany(() => Tag),
        }
    }

    isPublished(): boolean {
        return this.publishedAt !== null && Temporal.Instant.compare(this.publishedAt, now()) <= 0
    }
}

/** Posts readers can see: published, and not scheduled for later. Applied with `.scope(published)`. */
export function published(query: Query<typeof Post>): Query<typeof Post> {
    return query.whereNotNull('publishedAt').where('publishedAt', '<=', now())
}
