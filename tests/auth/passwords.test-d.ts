// The reset and verification proofs: the reset takes a Password, not a string; `auth.mail()` takes mailables whose data
// the auth mails provide; the framework's mailables are typed with that data.
import { passwords, type ResetPasswordMailData, type VerifyEmailMailData, verification } from 'mimarjs/auth'
import type { Password } from 'mimarjs/hash'
import type { HttpRequest } from 'mimarjs/http'
import { defineMail, type Mail, ResetPasswordMail, VerifyEmailMail } from 'mimarjs/mail'
import { html } from 'mimarjs/view'
import { assertTrue, assertType, type Equal } from '../../src/support/index.ts'
import type { AuthSetup } from 'mimarjs/auth'
import type { User } from './fixture.ts'

declare const password: Password
declare const user: User
declare const setup: AuthSetup
declare function showResetPassword(request: HttpRequest<{ token: string }>): Promise<never>
declare function verifyEmail(request: HttpRequest<{ id: string; hash: string }>): Promise<never>
declare const request: HttpRequest<{ id: string; hash: string }>

async function flows() {
    await passwords.sendResetLink('ada@example.com', showResetPassword)
    assertType<User | null>(await passwords.validate('ada@example.com', 'token'))
    assertType<User>(await passwords.reset({ email: 'ada@example.com', token: 'token', password }))
    // @ts-expect-error the new password is a Password, which v.password() gives
    await passwords.reset({ email: 'ada@example.com', token: 'token', password: 'secret' })

    assertType<boolean>(await verification.send(user, verifyEmail))
    assertType<string>(verification.url(user, verifyEmail))
    assertType<User>(await verification.verify(request))
}

assertTrue<Equal<typeof ResetPasswordMail, Mail<ResetPasswordMailData>>>()
assertTrue<Equal<typeof VerifyEmailMail, Mail<VerifyEmailMailData>>>()

// A mailable may use part of the data…
setup.mail({
    reset: defineMail({
        subject: 'Reset',
        view: (data: { url: string; name: string | null }) => html`<a href="${data.url}">${data.name}</a>`,
    }),
})
setup.mail({ verify: VerifyEmailMail, reset: ResetPasswordMail })
// …but not data the auth mails do not give.
// @ts-expect-error the reset mail has no `plan`
setup.mail({ reset: defineMail({ subject: 'Reset', view: (data: { url: string; plan: string }) => html`${data.url}${data.plan}` }) })
// @ts-expect-error nor a token for the verify mail
setup.mail({ verify: defineMail({ subject: 'Verify', view: (data: { token: string }) => html`${data.token}` }) })

export { flows }
