import type { HttpRequest } from 'mimarjs/http'
import { inertia } from 'mimarjs/inertia'
import { anyone, input, v } from 'mimarjs/validation'
import { Post } from 'app/models/post'

export const StorePost = input({
    title: v.string().required().max(255),
    publishOn: v.instant(),
}).authorize(anyone)

export async function index(_request: HttpRequest) {
    return inertia.render('Posts/Index', { posts: await Post.query().latest().paginate(20) })
}

/** Renders a page with a deferred prop, for the guides' typed-page samples. */
export async function show(request: HttpRequest<{ post: string }>) {
    const post = await Post.fromRoute(request, 'post')
    return inertia.render('Posts/Show', {
        post,
        comments: inertia.defer(() => [{ id: 1, body: 'First' }]),
    })
}

export async function store(request: HttpRequest) {
    await request.validate(StorePost)
    return inertia.render('Posts/Index', {})
}
