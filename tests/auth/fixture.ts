// An application with session authentication, as an application sets it up: a users table, the guard, the pages, a
// login form with throttling, and routes behind authenticate(), guest(), verified() and authVia().
import { auth, authenticate, authVia, guest, verified } from 'mimar/auth'
import { type HttpRequest, json, rateLimit, redirect, text } from 'mimar/http'
import { column, Model } from 'mimar/model'
import type { Router } from 'mimar/routing'
import { schema } from 'mimar/schema'
import { session } from 'mimar/session'
import { anyone, input, v } from 'mimar/validation'
import { setup } from '../fixtures/app/bootstrap.ts'

export class User extends Model('auth_users', {
    id: column.id(),
    name: column.string(),
    email: column.string(),
    password: column.password(),
    rememberToken: column.string().nullable().hidden(),
    emailVerifiedAt: column.timestamp().nullable(),
    ...column.timestamps(),
}) {}

declare module 'mimar' {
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
        table.string('password')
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

function whoami() {
    return json({ id: auth.id(), check: auth.check(), email: auth.user()?.email ?? null })
}

function sessionId() {
    return text(session.id())
}

const apiToken = authVia(async function apiToken(request) {
    if (request.bearerToken() !== 'good-token') return null
    return User.query().where('email', 'api@example.com').first()
})

export function web(route: Router): void {
    route.get('/login', showLogin).middleware(guest())
    route.post('/login', login).middleware(guest())
    route.post('/logout', logout)
    route.get('/home', home).middleware(authenticate())
    route.get('/dashboard', () => text('dashboard')).middleware(authenticate(), verified())
    route.get('/verify-email', verificationNotice).middleware(authenticate())
    route.post('/password', changePassword).middleware(authenticate())
    route.post('/logout-other-devices', logoutOtherDevices).middleware(authenticate())
    route.get('/whoami', whoami)
    route.get('/session-id', sessionId)
}

export function api(route: Router): void {
    route.group({ middleware: [apiToken, authenticate()] }, (group) => {
        group.get('/me', () => json({ email: auth.userOrFail().email }))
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
        setup.pages({ login: showLogin, home, verificationNotice })
    })
    .create()
