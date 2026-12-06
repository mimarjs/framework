import { routes } from 'app/generated/routes'
import type { StorePost } from 'app/http/handlers/posts'
import type { InputOf } from 'mimarjs/client'

export default function Register(form: InputOf<typeof StorePost>): string {
    const target = routes.auth.register.store()
    return `${target.method} ${target.url} ${form.title} ${form.publishOn ?? ''} ${routes.passwordReset.create.url()}`
}
