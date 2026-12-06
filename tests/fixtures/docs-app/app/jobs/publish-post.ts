import { now } from 'mimarjs'
import { defineJob } from 'mimarjs/queue'
import { Post } from 'app/models/post'

export const PublishPost = defineJob({
    name: 'posts.publish',
    tries: 3,
    backoff: ['10s', '1 minute'],
    async handle(payload: { postId: number }) {
        const post = await Post.findOrFail(payload.postId)
        await post.update({ publishedAt: now() })
    },
})
