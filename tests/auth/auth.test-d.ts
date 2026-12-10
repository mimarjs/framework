import type { AuthSetup, AuthUser } from 'mimarjs/auth'
import { auth } from 'mimarjs/auth'
import { text } from 'mimarjs/http'
import { column, Model } from 'mimarjs/model'
import { assertTrue, assertType, type Equal } from '../../src/support/index.ts'
import type { User } from './fixture.ts'

declare const setup: AuthSetup

class Visitor extends Model('visitors', { id: column.id(), email: column.string() }) {}
class SocialMember extends Model('social_members', { id: column.id(), email: column.string(), password: column.password().nullable() }) {}
class Member extends Model('members', { id: column.id(), username: column.string(), age: column.integer(), password: column.password() }) {}

// @ts-expect-error — a model without a password column cannot sign in
setup.session(Visitor)
setup.session(Member, { username: 'username' })
// A user who signs in with social login may have no password.
setup.session(SocialMember)
// @ts-expect-error — users sign in with a string column
setup.session(Member, { username: 'age' })
// @ts-expect-error — not a column of the model
setup.session(Member, { username: 'nickname' })

const login = () => text('login')
// @ts-expect-error — pages are handlers, not URLs
setup.pages({ login: '/login', home: login })
// @ts-expect-error — the home page is required
setup.pages({ login })
setup.pages({ login, home: login, verificationNotice: login })

// The application's Register names the user model, so the helpers return its rows.
assertTrue<Equal<AuthUser, User>>()
assertTrue<Equal<ReturnType<typeof auth.user>, User | null>>()
assertTrue<Equal<ReturnType<typeof auth.userOrFail>, User>>()
const email: string = auth.userOrFail().email
assertType<number | string | null>(auth.id())
assertType<boolean>(auth.check())

export { email }
