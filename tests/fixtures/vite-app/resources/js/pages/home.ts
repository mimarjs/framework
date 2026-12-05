import { routes } from 'app/generated/routes'
import { greet } from 'app/resources/js/lib/greet.ts'

export function home(): string {
    return `<a href="${routes.home().url}">${greet('home')}</a>`
}
