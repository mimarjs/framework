// Type proofs ported from the routes spike: path parameters are checked against handlers, and links are checked
// against the handler's own parameters, with no names and no generated types.
import { type HttpRequest, json } from '../../src/http/index.ts'
import { assertTrue, type Equal, type Simplify } from '../../src/support/index.ts'
import type { PathParams } from '../../src/routing/paths.ts'
import type { Router } from '../../src/routing/router.ts'
import { route } from '../../src/routing/urls.ts'

assertTrue<Equal<Simplify<PathParams<'/posts/{post}'>>, { post: string }>>()
assertTrue<Equal<Simplify<PathParams<'/posts/{post}/comments/{comment?}'>>, { post: string; comment?: string }>>()
assertTrue<Equal<Simplify<PathParams<'/files/{path...}'>>, { path: string }>>()
assertTrue<Equal<Simplify<PathParams<'/health'>>, {}>>()

const posts = {
    index: (_request: HttpRequest) => json([]),
    show: (_request: HttpRequest<{ post: string }>) => json({}),
    comment: (_request: HttpRequest<{ post: string; comment?: string }>) => json({}),
}
declare const router: Router

router.get('/posts', posts.index)
router.get('/posts/{post}', posts.show)
router.get('/posts/{post}/comments/{comment?}', posts.comment)
// a handler may ignore parameters the path supplies
router.get('/posts/{post}/preview', posts.index)
// @ts-expect-error — the handler needs {post}, the path supplies {id}
router.get('/posts/{id}', posts.show)
// @ts-expect-error — the handler needs {post}, the path supplies nothing
router.get('/posts', posts.show)

router.resource('/posts', { index: posts.index, show: posts.show })
router.resource('/articles', { show: posts.show }, { parameter: 'post' })
// @ts-expect-error — the resource parameter of /articles is {article}, the handler wants {post}
router.resource('/articles', { show: posts.show })
router.resource('/blog-posts', { show: (_request: HttpRequest<{ blog_post: string }>) => json({}) })
// @ts-expect-error — the parameter of /blog-posts is {blog_post}, in snake case
router.resource('/blog-posts', { show: (_request: HttpRequest<{ 'blog-post': string }>) => json({}) })

route(posts.index)
route(posts.index, {}, { page: 2 })
route(posts.show, { post: 42 })
route(posts.show, { post: { id: 7 } })
route(posts.comment, { post: 1 })
route(posts.comment, { post: 1, comment: 7 })
// @ts-expect-error — missing parameter
route(posts.show)
// @ts-expect-error — wrong parameter name
route(posts.show, { id: 1 })
// @ts-expect-error — not a handler
route('posts.show', { post: 1 })
