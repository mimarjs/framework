import { text } from 'mimarjs/http'
import type { Router } from 'mimarjs/routing'
import * as register from '../app/http/handlers/auth/register.ts'
import * as passwordReset from '../app/http/handlers/password-reset.ts'
import * as posts from '../app/http/handlers/posts.ts'

export default function web(route: Router): void {
    route.get('/posts', posts.index)
    route.get('/posts/{post}', posts.show)
    route.post('/posts', posts.store)
    route.put('/posts/{post}', posts.update)
    route.patch('/posts/{post}', posts.update)
    route.get('/posts/{post}/comments/{comment?}', posts.comments)
    route.get('/register', register.create)
    route.post('/register', register.store)
    route.get('/forgot-password', passwordReset.create)
    route.get('/ping', () => text('pong'))
    route.redirect('/home', '/posts')
}
