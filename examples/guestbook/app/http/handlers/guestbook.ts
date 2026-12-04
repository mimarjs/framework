import { abort, now, resolve } from 'mimar'
import { file, type HttpRequest, view } from 'mimar/http'
import { redirectRoute } from 'mimar/routing'
import { flash } from 'mimar/session'
import { head } from 'mimar/view'
import { SignGuestbook } from 'app/http/inputs/sign-guestbook'
import { Guestbook } from 'app/services/guestbook'
import * as pages from 'app/resources/views/guestbook.ts'

export function index(_request: HttpRequest) {
    head.merge({ title: 'Sign the guestbook', description: 'Leave a message, and a photo if you like.' })
    return view(pages.index, resolve(Guestbook).all(), flash.get<string>('status'))
}

export async function store(request: HttpRequest) {
    // On failure, validate() sends the browser back to the form with the errors and what was typed.
    const form = await request.validate(SignGuestbook)
    await resolve(Guestbook).sign(form, now())
    return redirectRoute(index).with('status', 'Thank you for signing!')
}

export function photo(request: HttpRequest<{ entry: string }>) {
    const guestbook = resolve(Guestbook)
    const entry = guestbook.find(request.paramInt('entry')) ?? abort(404)
    return file(guestbook.photoPath(entry) ?? abort(404))
}
