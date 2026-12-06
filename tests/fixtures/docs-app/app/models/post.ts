import { now } from 'mimarjs'
import { belongsTo, column, Model } from 'mimarjs/model'
import { User } from 'app/models/user'

export class Post extends Model('posts', {
    id: column.id(),
    userId: column.foreignId(),
    title: column.string(),
    slug: column.string(),
    body: column.text(),
    publishedAt: column.timestamp().nullable(),
    ...column.timestamps(),
}) {
    static override routeKey = 'slug'

    override relations() {
        return { author: belongsTo(() => User, { foreignKey: 'userId' }) }
    }

    isPublished(): boolean {
        return this.publishedAt !== null && Temporal.Instant.compare(this.publishedAt, now()) <= 0
    }
}
