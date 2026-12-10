// An application with session authentication, as an application sets it up: a users table, the guard, the pages, a
// login form with throttling, password reset, email verification and password confirmation, and routes behind
// authenticate(), guest(), verified(), confirmPassword() and authVia().
import { auth, authenticate, authVia, confirmPassword, guest, passwords, verification, verified } from 'mimarjs/auth'
import { type HttpRequest, json, rateLimit, redirect, text } from 'mimarjs/http'
import { column, Model } from 'mimarjs/model'
import type { Router } from 'mimarjs/routing'
import { schema } from 'mimarjs/schema'
import { session } from 'mimarjs/session'
import { anyone, input, v } from 'mimarjs/validation'
import { setup } from '../fixtures/app/bootstrap.ts'

export class User extends Model('auth_users', {
    id: column.id(),
    name: column.string(),
    email: column.string(),
    // Nullable: a user who signs in with social login may have no password.
    password: column.password().nullable(),
    rememberToken: column.string().nullable().hidden(),
    emailVerifiedAt: column.timestamp().nullable(),
    ...column.timestamps(),
}) {}

declare module 'mimarjs' {
    interface Register {
        user: User
    }
}

/** Creates the users table (dropping an old one). */
export async function createUsersTable(): Promise<void> {
    await schema.dropIfExists('auth_users')
    await schema.create('auth_users', (table) => {
        table.id()
        table.string('name')
        table.string('email').unique()
        table.string('password').nullable()
        table.rememberToken()
        table.timestamp('email_verified_at').nullable()
        table.timestamps()
    })
}

export function showLogin() {
    return text('login page')
}

export function home() {
    return json({ email: auth.userOrFail().email })
}

export function verificationNotice() {
    return text('verify your email')
}

export function showConfirmPassword() {
    return text('confirm your password')
}

const Login = input({
    email: v.string().required().email(),
    password: v.password().required(),
    remember: v.boolean(),
}).authorize(anyone)

async function login(request: HttpRequest) {
    const data = await request.validate(Login)
    const key = `login:${data.email.toLowerCase()}|${request.ip}`
    await rateLimit.attempt(key, { perMinute: 5 })
    await auth.attempt({ email: data.email, password: data.password }, { remember: data.remember === true })
    await rateLimit.clear(key)
    return auth.redirectIntended(home)
}

const SocialLogin = input({ email: v.string().required().email(), remember: v.boolean() }).authorize(anyone)

/** Signs a user in without a password, as a social login callback does once the provider vouches for the user. */
async function socialLogin(request: HttpRequest) {
    const data = await request.validate(SocialLogin)
    const user = await User.query().where('email', data.email).firstOrFail()
    await auth.login(user, { remember: data.remember === true })
    return redirect('/home')
}

async function logout() {
    await auth.logout()
    return redirect('/')
}

const ChangePassword = input({ password: v.password().required() }).authorize(anyone)

async function changePassword(request: HttpRequest) {
    const data = await request.validate(ChangePassword)
    await auth.updatePassword(auth.userOrFail(), data.password)
    return json({ changed: true })
}

const CurrentPassword = input({ password: v.password().required() }).authorize(anyone)

async function logoutOtherDevices(request: HttpRequest) {
    const data = await request.validate(CurrentPassword)
    await auth.logoutOtherDevices(data.password)
    return json({ done: true })
}

async function storeConfirmPassword(request: HttpRequest) {
    const data = await request.validate(CurrentPassword)
    await auth.confirmPassword(data.password)
    return auth.redirectIntended(home)
}

function whoami() {
    return json({ id: auth.id(), check: auth.check(), email: auth.user()?.email ?? null })
}

function sessionId() {
    return text(session.id())
}

const ForgotPassword = input({ email: v.string().required().email() }).authorize(anyone)

async function sendResetLink(request: HttpRequest) {
    const form = await request.validate(ForgotPassword)
    await passwords.sendResetLink(form.email, showResetPassword)
    return json({ status: 'If that email has an account, we have sent it a reset link.' })
}

export async function showResetPassword(request: HttpRequest<{ token: string }>) {
    const { email } = await request.query({ email: v.string().required() })
    const token = request.param('token')
    return json({ token, email, valid: (await passwords.validate(email, token)) !== null })
}

const ResetPassword = input({
    token: v.string().required(),
    email: v.string().required().email(),
    password: v.password().required(),
}).authorize(anyone)

async function resetPassword(request: HttpRequest) {
    const user = await passwords.reset(await request.validate(ResetPassword))
    return json({ reset: user.email })
}

async function resendVerification() {
    return json({ sent: await verification.send(auth.userOrFail(), verifyEmail) })
}

export async function verifyEmail(request: HttpRequest<{ id: string; hash: string }>) {
    await verification.verify(request)
    return auth.redirectIntended(home)
}

const apiToken = authVia(async function apiToken(request) {
    if (request.bearerToken() !== 'good-token') return null
    return User.query().where('email', 'api@example.com').first()
})

export function web(route: Router): void {
    route.get('/login', showLogin).middleware(guest())
    route.post('/login', login).middleware(guest())
    route.post('/login/social', socialLogin).middleware(guest())
    route.post('/logout', logout)
    route.get('/home', home).middleware(authenticate())
    route.get('/dashboard', () => text('dashboard')).middleware(authenticate(), verified())
    route.get('/verify-email', verificationNotice).middleware(authenticate())
    route.post('/password', changePassword).middleware(authenticate())
    route.post('/logout-other-devices', logoutOtherDevices).middleware(authenticate())
    route.get('/whoami', whoami)
    route.get('/session-id', sessionId)
    route.post('/forgot-password', sendResetLink).middleware(guest())
    route.get('/reset-password/{token}', showResetPassword).middleware(guest())
    route.post('/reset-password', resetPassword).middleware(guest())
    route.post('/email/verification-notification', resendVerification).middleware(authenticate())
    route.get('/verify-email/{id}/{hash}', verifyEmail).middleware(authenticate())
    route.get('/confirm-password', showConfirmPassword).middleware(authenticate())
    route.post('/confirm-password', storeConfirmPassword).middleware(authenticate())
    route.get('/sensitive', () => text('sensitive')).middleware(authenticate(), confirmPassword())
    route.post('/sensitive', () => text('changed')).middleware(authenticate(), confirmPassword())
}

export function api(route: Router): void {
    route.group({ middleware: [apiToken, authenticate()] }, (group) => {
        group.get('/me', () => json({ email: auth.userOrFail().email }))
        group.get('/sensitive', () => json({ sensitive: true })).middleware(confirmPassword())
    })
    route.get('/whoami', () => whoami())
}

/** The application: the session guard, the pages and the routes. */
export const application = setup
    .withRouting((routing) => {
        routing.web(web)
        routing.api(api)
    })
    .withAuth((setup) => {
        setup.session(User)
        setup.pages({ login: showLogin, home, verificationNotice, confirmPassword: showConfirmPassword })
    })
    .create()
