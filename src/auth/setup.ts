// What `.withAuth((auth) => …)` receives: the session guard and the pages the framework redirects to.
import type { PasswordHash } from '../hash/index.ts'
import type { Handler } from '../http/index.ts'
import type { AnyModel } from '../model/index.ts'
import { type AuthPages, type SessionGuard, sessionGuard } from './manager.ts'

/** A row that can sign in: it has an id and a password column. */
export interface Authenticatable {
    readonly id: number | string
    readonly password: PasswordHash
}

/** The string columns of a row: what users may sign in with. */
type StringProperties<T> = { [K in keyof T]-?: T[K] extends string ? K : never }[keyof T] & string

export interface AuthSetup {
    /**
     * The session guard: `auth.session(User)`. The model needs an id, a `password: column.password()` and the column users
     * sign in with (`email`, or `options.username`). `rememberToken` enables "remember me", `emailVerifiedAt` `verified()`.
     */
    session<M extends AnyModel & (new () => Authenticatable)>(model: M, options?: { username?: StringProperties<InstanceType<M>> }): void
    /** The handlers the framework redirects to. Handlers, not URLs. */
    pages(pages: { login: Handler<any>; home: Handler<any>; verificationNotice?: Handler<any> }): void
}

/** Collects what the application's withAuth() callbacks set up. */
export class AuthRegistry {
    guard: SessionGuard | null = null
    pages: AuthPages | null = null
    readonly problems: string[] = []
    #sessions = 0

    readonly setup: AuthSetup = {
        session: (model, options = {}) => {
            this.#sessions++
            if (this.#sessions > 1) {
                this.problems.push('auth.session() is called twice. There is one session guard: call it once, in bootstrap/app.ts.')
                return
            }
            const result = sessionGuard(model, options.username ?? 'email')
            this.problems.push(...result.problems)
            this.guard = result.guard
        },
        pages: (pages) => {
            const entries = Object.entries(pages ?? {}).filter(([, handler]) => handler !== undefined)
            const wrong = entries.filter(([, handler]) => typeof handler !== 'function').map(([name]) => name)
            if (wrong.length > 0) {
                this.problems.push(
                    `auth.pages() takes handlers, not URLs: ${wrong.join(', ')}. Write auth.pages({ login: login.create, home: dashboard.show }).`,
                )
                return
            }
            if (typeof pages.login !== 'function' || typeof pages.home !== 'function') {
                this.problems.push(
                    'auth.pages() needs the login and home handlers: auth.pages({ login: login.create, home: dashboard.show }).',
                )
                return
            }
            this.pages = Object.freeze({ ...pages })
        },
    }
}
