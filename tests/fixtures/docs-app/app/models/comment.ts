import { belongsTo, column, Model } from 'mimarjs/model'
import { Post } from 'app/models/post'
import { User } from 'app/models/user'

/** A signed-in reader's comment under a post. */
export class Comment extends Model('comments', {
    id: column.id(),
    postId: column.foreignId(),
    userId: column.foreignId(),
    body: column.text(),
    approved: column.boolean().default(),
    ...column.timestamps(),
}) {
    override relations() {
        return {
            post: belongsTo(() => Post),
            author: belongsTo(() => User, { foreignKey: 'userId' }),
            user: belongsTo(() => User),
        }
    }
}
