import { defineConfig } from 'mimarjs'
import { slug } from 'mimarjs/str'

// Where sessions are kept, how long they last, and their cookie.
//
// Each setting is read from the environment variable it names, with its default after it. Change a default here, or
// set a value in code, such as one no variable can hold; a setting this file leaves out keeps the framework's value.
// `npx mimar config:show session` prints the values in use, and `npx mimar docs session` is the guide.
export default defineConfig('session', (session, env) => {
    session.driver = env.string('SESSION_DRIVER', 'database')
    session.lifetime = env.duration('SESSION_LIFETIME', '120 minutes')
    session.expireOnClose = env.boolean('SESSION_EXPIRE_ON_CLOSE', false)

    // The cookie that carries the session's ID.
    session.cookie = env.string('SESSION_COOKIE', `${slug(env.string('APP_NAME', 'Mimar')) || 'mimar'}-session`)
    session.domain = env.string('SESSION_DOMAIN') ?? null
    session.path = env.string('SESSION_PATH', '/')
    session.secure = env.boolean('SESSION_SECURE_COOKIE', env.string('APP_URL', 'http://localhost:8000').startsWith('https:'))
    session.sameSite = env.enum('SESSION_SAME_SITE', ['lax', 'strict', 'none'], 'lax')

    // Where the file driver keeps sessions, and the database or Redis connection (null is the default one) and table.
    session.files = 'storage/framework/sessions'
    session.connection = env.string('SESSION_CONNECTION') ?? null
    session.table = env.string('SESSION_TABLE', 'sessions')
})
