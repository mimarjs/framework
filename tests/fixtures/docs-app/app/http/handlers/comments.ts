import { auth } from 'mimarjs/auth'
import type { HttpRequest } from 'mimarjs/http'
import { mail } from 'mimarjs/mail'
import { redirectRoute, url } from 'mimarjs/routing'
import { authenticated, input, v } from 'mimarjs/validation'
import * as posts from 'app/http/handlers/posts'
import { NewComment } from 'app/mail/new-comment'
import { Post, published } from 'app/models/post'

const AddComment = input({
    body: v.string().required().min(2).max(2000).label('comment'),
}).authorize(authenticated)

/** Adds the signed-in user's comment under a published post, and mails the post's author from a worker. */
export async function store(request: HttpRequest<{ post: string }>) {
    const post = await Post.query().scope(published).with('author').fromRoute(request, 'post')
    const form = await request.validate(AddComment)
    const commenter = auth.userOrFail()
    await post.related('comments').create({ body: form.body, userId: commenter.id })
    if (commenter.id !== post.userId) {
        await mail.to(post.author).queue(
            NewComment.with({
                postTitle: post.title,
                postUrl: url.route(posts.show, { post }),
                commenter: commenter.name,
                excerpt: form.body.slice(0, 200),
            }),
        )
    }
    return redirectRoute(posts.show, { post }).with('status', 'Thank you for your comment.')
}
