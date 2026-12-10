// What `.withAuth((auth) => …)` receives: the session guard and the pages the framework redirects to.
import type { PasswordHash } from '../hash/index.ts'
import type { Handler } from '../http/index.ts'
import type { AnyModel } from '../model/index.ts'
import { type AuthPages, type ResetPasswordMailData, type SessionGuard, sessionGuard, type VerifyEmailMailData } from './manager.ts'

/**
 * A row that can sign in: it has an id and a password column. The column may be nullable, for users who sign in only
 * through a social login provider.
 */
export interface Authenticatable {
    readonly id: number | string
    readonly password: PasswordHash | null
}

/** The string columns of a row: what users may sign in with. */
type StringProperties<T> = { [K in keyof T]-?: T[K] extends string ? K : never }[keyof T] & string

/** A mailable that can send one of the auth mails: what `defineMail` returns, taking (part of) that mail's data. */
export interface AuthMailable<D> {
    readonly with: (data: D) => object
}

/** The mailables `auth.mail()` replaces. */
export interface AuthMailables {
    /** Sent by `passwords.sendResetLink()`. Its data: `url`, `token`, `email`, `name`, `minutes`. */
    readonly reset?: AuthMailable<ResetPasswordMailData> | undefined
    /** Sent by `verification.send()`. Its data: `url`, `email`, `name`, `minutes`. */
    readonly verify?: AuthMailable<VerifyEmailMailData> | undefined
}

export interface AuthSetup {
    /**
     * The session guard: `auth.session(User)`. The model needs an id, a `password: column.password()` and the column users
     * sign in with (`email`, or `options.username`). `rememberToken` enables "remember me", `emailVerifiedAt` `verified()`.
     */
    session<M extends AnyModel & (new () => Authenticatable)>(model: M, options?: { username?: StringProperties<InstanceType<M>> }): void
    /** The handlers the framework redirects to. Handlers, not URLs. */
    pages(pages: { login: Handler<any>; home: Handler<any>; verificationNotice?: Handler<any>; confirmPassword?: Handler<any> }): void
    /**
     * The application's own reset and verification mails, in place of ResetPasswordMail and VerifyEmailMail:
     * `auth.mail({ reset: ResetYourPassword })`.
     */
    mail(mailables: AuthMailables): void
}

/** Collects what the application's withAuth() callbacks set up. */
export class AuthRegistry {
    guard: SessionGuard | null = null
    pages: AuthPages | null = null
    mailables: AuthMailables = {}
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
        mail: (mailables) => {
            const entries = Object.entries(mailables ?? {}).filter(([, mailable]) => mailable !== undefined)
            const unknown = entries.filter(([name]) => name !== 'reset' && name !== 'verify').map(([name]) => name)
            const wrong = entries
                .filter(([, mailable]) => typeof (mailable as { with?: unknown })?.with !== 'function')
                .map(([name]) => name)
            if (unknown.length > 0) this.problems.push(`auth.mail() replaces the reset and verify mails, not ${unknown.join(', ')}.`)
            if (wrong.length > 0) {
                this.problems.push(
                    `auth.mail() takes mailables made with defineMail(): ${wrong.join(', ')} ${wrong.length === 1 ? 'is' : 'are'} not. Write auth.mail({ reset: ResetYourPassword }).`,
                )
            }
            if (unknown.length > 0 || wrong.length > 0) return
            this.mailables = Object.freeze({ ...this.mailables, ...mailables })
        },
    }
}
