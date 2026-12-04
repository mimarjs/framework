// The signed-in user of one unit of work, in the scope's user slot. Sign-in and sign-out change it in place, so code
// that runs later in the same request sees the change.
import { type UserRef, userSlot } from '../scope/index.ts'

/** What to do with the "remember me" cookie when the response goes out. */
export type RememberCookie = { readonly kind: 'set'; readonly value: string } | { readonly kind: 'clear' }

export class AuthState implements UserRef {
    current: object | null
    /** The browser holds a "remember me" cookie, or signed in with `remember`. */
    remembered = false
    /** A cookie change for the response. */
    cookie: RememberCookie | null = null

    constructor(user: object | null = null) {
        this.current = user
    }
}

/** The current unit of work's auth state, or undefined when nothing set one (a command, a route without auth). */
export function currentState(): AuthState | undefined {
    const ref = userSlot.get()
    return ref instanceof AuthState ? ref : undefined
}
