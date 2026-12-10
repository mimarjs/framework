// install:api: bearer tokens for the application's users, as Laravel's `install:api` adds Sanctum. It writes the
// ApiToken model and its migration, the middleware that signs a request in by its token, routes/api.ts with the routes
// that issue, use and revoke tokens, and their tests; then it mounts routes/api.ts in bootstrap/app.ts. Unlike the
// make: generators it edits that one file, and only where it reads as the starter wrote it; otherwise it prints the
// lines to add. All the files are checked before any is written, so a refusal leaves the application as it was. When
// app/models/user.ts has the starter kits' two-factor columns, the token route asks those users for a code too.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { defineCommand, flag, type Io } from '../console/index.ts'
import { currentApplication } from '../scope/index.ts'
import type { Application } from './application.ts'
import { generate, migrationFile, Refusal, write } from './generators.ts'
import {
    apiRoutesStub,
    apiTokenMiddlewareStub,
    apiTokenModelStub,
    apiTokensMigrationStub,
    tokensHandlerStub,
    tokensTestStub,
    twoFactorTokensHandlerStub,
    twoFactorTokensTestStub,
    userHandlerStub,
    userTestStub,
} from './stubs/api.ts'

const routesImport = "import api from 'app/routes/api'"

/** Mounts routes/api.ts in bootstrap/app.ts. Returns what happened, or the lines to add when the file reads otherwise. */
function mountRoutes(application: Application): 'mounted' | 'already' | readonly string[] {
    const lines = [routesImport, 'routing.web(web).api(api)']
    const file = application.path('bootstrap', 'app.ts')
    if (!existsSync(file)) return lines
    const text = readFileSync(file, 'utf8')
    if (text.includes("from 'app/routes/api'")) return 'already'
    const webImport = "import web from 'app/routes/web'"
    const call = 'routing.web(web)'
    const once = (part: string) => text.split(part).length === 2
    if (!once(webImport) || !once(call) || text.includes('.api(')) return lines
    const newline = text.includes('\r\n') ? '\r\n' : '\n'
    writeFileSync(file, text.replace(webImport, `${routesImport}${newline}${webImport}`).replace(call, 'routing.web(web).api(api)'))
    return 'mounted'
}

/** The starter kits' two-factor columns, which the two-factor tokens handler reads. */
const twoFactorColumns = ['twoFactorSecret', 'twoFactorRecoveryCodes', 'twoFactorConfirmedAt']

/** Whether the User model declares every two-factor column, outside comments. */
function hasTwoFactor(userModel: string): boolean {
    return twoFactorColumns.every((column) => new RegExp(`^\\s*${column}\\s*:`, 'm').test(userModel))
}

function created(io: Io, path: string): void {
    io.line(`Created ${path}`)
}

export const installApi = defineCommand({
    name: 'install:api',
    description:
        'Add bearer tokens for the users: the ApiToken model and migration, its middleware, routes/api.ts (issue, use and revoke a token) and tests.',
    flags: { force: flag.boolean('Replace the files that already exist.') },
    run({ flags, io }) {
        return generate(io, () => {
            const application = currentApplication('install:api') as Application
            const userModel = application.path('app', 'models', 'user.ts')
            if (!existsSync(userModel)) {
                throw new Refusal(
                    'install:api gives tokens to the users of app/models/user.ts, which this application does not have. Create it first: npx mimar make:model User --migration',
                )
            }
            const twoFactor = hasTwoFactor(readFileSync(userModel, 'utf8'))
            const migrations = application.migrationsFolder
            if (migrations === false) {
                throw new Refusal(
                    'Migrations are not discovered in this application (withDiscovery({ migrations: false })), so the api_tokens table would never be created.',
                )
            }
            const files: [path: string, text: string][] = [
                ['app/models/api-token.ts', apiTokenModelStub],
                ['app/http/middleware/api-token.ts', apiTokenMiddlewareStub],
                ['app/http/handlers/api/tokens.ts', twoFactor ? twoFactorTokensHandlerStub : tokensHandlerStub],
                ['app/http/handlers/api/user.ts', userHandlerStub],
                ['routes/api.ts', apiRoutesStub],
            ]
            const testable = ['tests/setup.ts', 'database/factories/user.ts'].every((path) =>
                existsSync(application.path(...path.split('/'))),
            )
            if (testable) {
                files.push(
                    ['tests/feature/api/tokens.test.ts', twoFactor ? twoFactorTokensTestStub : tokensTestStub],
                    ['tests/feature/api/user.test.ts', userTestStub],
                )
            }

            // A second run keeps the migration it wrote: another would create the table twice.
            const folder = migrations.replace(/\/+$/, '')
            const folderPath = application.path(...folder.split('/'))
            const migration = existsSync(folderPath)
                ? readdirSync(folderPath).find((file) => /^\d{4}_\d{2}_\d{2}_\d{6}_create_api_tokens_table\.ts$/.test(file))
                : undefined
            const existing = files.map(([path]) => path).filter((path) => existsSync(application.path(...path.split('/'))))
            if (migration !== undefined) existing.splice(1, 0, `${folder}/${migration}`)
            if (existing.length > 0 && !flags.force) {
                throw new Refusal(
                    `install:api has run here before: ${existing.join(', ')} ${existing.length === 1 ? 'exists' : 'exist'}. Pass --force to replace the files (the migration is kept).`,
                )
            }

            const [model, ...rest] = files
            created(io, write(model![0], model![1], true))
            if (migration === undefined)
                created(io, write(migrationFile(application, folder, 'create_api_tokens_table'), apiTokensMigrationStub, false))
            for (const [path, text] of rest) created(io, write(path, text, true))

            const mounted = mountRoutes(application)
            if (mounted === 'mounted') io.line('Mounted routes/api.ts under /api in bootstrap/app.ts')
            else if (mounted !== 'already') {
                io.line('Mount routes/api.ts in bootstrap/app.ts:')
                io.newLine()
                for (const line of mounted) io.line(`    ${line}`)
                io.newLine()
            }
            if (!testable) io.line('No tests written: they use tests/setup.ts and the users factory in database/factories/user.ts.')
            if (twoFactor) {
                io.line(
                    'Users with two-factor authentication on (app/models/user.ts) send a code from their authenticator app, or a recoveryCode, as well.',
                )
            }
            io.line(
                'Next: npx mimar migrate. POST /api/tokens with an email, a password and a deviceName answers with a token; send it as Authorization: Bearer <token>.',
            )
        })
    },
})
