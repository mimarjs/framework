import { belongsTo, column, Model } from 'mimarjs/model'
import { User } from './user.ts'

export class Post extends Model('client_posts', {
    id: column.id(),
    userId: column.foreignId(),
    title: column.string(),
    publishedAt: column.timestamp().nullable(),
}) {
    override relations() {
        return { user: belongsTo(() => User) }
    }
}
