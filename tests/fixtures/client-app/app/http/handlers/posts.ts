import { type HttpRequest, json, redirect } from 'mimarjs/http'
import { inertia } from 'mimarjs/inertia'
import { redirectRoute } from 'mimarjs/routing'
import { anyone, input, v } from 'mimarjs/validation'
import { Post } from '../../models/post.ts'

// Marks this file's code: the browser bundle must not contain it.
const serverOnly = 'SERVER-ONLY-POSTS-HANDLER'

export const StorePost = input({ title: v.string().required(), publishOn: v.date() }).authorize(anyone)

export async function index(_request: HttpRequest) {
    return inertia.render('Posts/Index', { posts: await Post.query().get(), marker: serverOnly })
}

export async function show(request: HttpRequest<{ post: string }>) {
    const post = await (await Post.fromRoute(request, 'post')).load('user')
    if (post.publishedAt === null) return redirect('/posts')
    return inertia.render('Posts/Show', {
        post,
        comments: inertia.defer(async () => [{ body: 'First', at: Temporal.Now.instant() }]),
    })
}

export async function store(request: HttpRequest) {
    const values = await request.validate(StorePost)
    return redirectRoute(show, { post: values.title })
}

export async function update(_request: HttpRequest<{ post: string }>) {
    return redirect('/posts')
}

export async function comments(request: HttpRequest<{ post: string; comment?: string }>) {
    return json({ post: request.params.post })
}
