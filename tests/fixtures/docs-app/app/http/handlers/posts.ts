import { now } from 'mimarjs'
import { auth, authorize, can } from 'mimarjs/auth'
import type { HttpRequest } from 'mimarjs/http'
import { inertia } from 'mimarjs/inertia'
import { redirectRoute } from 'mimarjs/routing'
import { slug } from 'mimarjs/str'
import { authenticated, input, v } from 'mimarjs/validation'
import { Post, published } from 'app/models/post'
import { PostPolicy } from 'app/policies/post-policy'

/** What the post form sends. The author is whoever is signed in, never a field. */
export const SavePost = input({
    title: v.string().required().max(200),
    body: v.string().required().max(20_000),
    publish: v.boolean(),
}).authorize(authenticated)

/** A slug no post has yet: the title's, and with `-2`, `-3` … when taken. */
async function uniqueSlug(title: string): Promise<string> {
    const base = slug(title) || 'post'
    let candidate = base
    for (let attempt = 2; await Post.query().where('slug', candidate).exists(); attempt++) candidate = `${base}-${attempt}`
    return candidate
}

/** The published posts, newest first, ten to a page. */
export async function index(_request: HttpRequest) {
    const posts = await Post.query().scope(published).with('author').withCount('comments').latest('publishedAt').paginate(10)
    return inertia.render('Posts/Index', {
        posts: posts.map((post) => ({
            slug: post.slug,
            title: post.title,
            excerpt: post.body.slice(0, 200),
            publishedAt: post.publishedAt,
            author: post.author.name,
            commentsCount: post.commentsCount,
        })),
    })
}

/** A post with its comments, oldest first. A draft is for its author: anyone else gets a 404. */
export async function show(request: HttpRequest<{ post: string }>) {
    const post = await Post.query()
        .with('author')
        .with('comments', (comments) => comments.oldest().with('author'))
        .fromRoute(request, 'post')
    await authorize(PostPolicy.view, post)
    return inertia.render('Posts/Show', {
        post: { slug: post.slug, title: post.title, body: post.body, publishedAt: post.publishedAt, author: post.author.name },
        comments: post.comments.map((comment) => ({
            id: comment.id,
            body: comment.body,
            createdAt: comment.createdAt,
            author: comment.author.name,
        })),
        can: { update: await can(PostPolicy.update, post), delete: await can(PostPolicy.delete, post) },
    })
}

export function create(_request: HttpRequest) {
    return inertia.render('Posts/Create')
}

export async function store(request: HttpRequest) {
    const form = await request.validate(SavePost)
    const post = await Post.create({
        userId: auth.userOrFail().id,
        title: form.title,
        slug: await uniqueSlug(form.title),
        body: form.body,
        publishedAt: form.publish === true ? now() : null,
    })
    return redirectRoute(show, { post }).with('status', post.isPublished() ? 'Your post is published.' : 'Saved as a draft.')
}

export async function edit(request: HttpRequest<{ post: string }>) {
    const post = await Post.fromRoute(request, 'post')
    await authorize(PostPolicy.update, post)
    return inertia.render('Posts/Edit', {
        post: { slug: post.slug, title: post.title, body: post.body, published: post.publishedAt !== null },
    })
}

export async function update(request: HttpRequest<{ post: string }>) {
    const post = await Post.fromRoute(request, 'post')
    await authorize(PostPolicy.update, post)
    const form = await request.validate(SavePost)
    await post.update({ title: form.title, body: form.body, publishedAt: form.publish === true ? (post.publishedAt ?? now()) : null })
    return redirectRoute(show, { post }).with('status', 'Saved.')
}

export async function destroy(request: HttpRequest<{ post: string }>) {
    const post = await Post.fromRoute(request, 'post')
    await authorize(PostPolicy.delete, post)
    await post.delete()
    return redirectRoute(index).with('status', 'The post was deleted.')
}
