// The mails authentication sends: the password reset link and the email verification link. An application replaces
// either with its own mailable through `withAuth((auth) => auth.mail({ reset, verify }))`. The wording goes through
// t(), so lang/<locale>.json translates it.
import type { ResetPasswordMailData, VerifyEmailMailData } from '../auth/index.ts'
import { html, t } from '../view/index.ts'
import { button, mailLayout, subcopy } from './components.ts'
import { defineMail } from './mail.ts'

function greeting(name: string | null) {
    return name === null ? t('Hello!') : t('Hello :name!', { name })
}

function linkCopy(url: string, action: string) {
    return subcopy(
        html`${t('If you\'re having trouble clicking the ":action" button, copy and paste the URL below into your web browser:', { action })}
<a href="${url}">${url}</a>`,
    )
}

/** The password reset link, sent by `passwords.sendResetLink()`. */
export const ResetPasswordMail = defineMail({
    name: 'ResetPasswordMail',
    subject: () => t('Reset Password Notification'),
    view: (data: ResetPasswordMailData) => {
        const action = t('Reset Password')
        return mailLayout(
            html`<h1>${greeting(data.name)}</h1>
<p>${t('You are receiving this email because we received a password reset request for your account.')}</p>
${button(data.url, action)}
<p>${t('This password reset link will expire in :count minutes.', { count: data.minutes })}</p>
<p>${t('If you did not request a password reset, no further action is required.')}</p>
${linkCopy(data.url, action)}`,
            { preheader: t('Reset your password') },
        )
    },
})

/** The email verification link, sent by `verification.send()`. */
export const VerifyEmailMail = defineMail({
    name: 'VerifyEmailMail',
    subject: () => t('Verify Email Address'),
    view: (data: VerifyEmailMailData) => {
        const action = t('Verify Email Address')
        return mailLayout(
            html`<h1>${greeting(data.name)}</h1>
<p>${t('Please click the button below to verify your email address.')}</p>
${button(data.url, action)}
<p>${t('This verification link will expire in :count minutes.', { count: data.minutes })}</p>
<p>${t('If you did not create an account, no further action is required.')}</p>
${linkCopy(data.url, action)}`,
            { preheader: t('Verify your email address') },
        )
    },
})
