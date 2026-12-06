// A page as browser code writes it, without JSX: the props come from the handler, the links from the generated routes.
import { routes } from 'app/generated/routes'
import type { show } from 'app/http/handlers/posts'
import type { PageProps } from 'mimarjs/client'

export default function Show({ post, comments }: PageProps<typeof show>): string {
    const link = routes.posts.show({ post: post.id })
    const author = post.user.name.toUpperCase()
    const first = comments?.[0]?.at.slice(0, 10) ?? 'none'
    return `${post.title} by ${author} (${post.publishedAt ?? 'draft'}) ${link.method} ${link.url} ${first}`
}
