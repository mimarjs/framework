// The make:* generators: each writes its file, refuses to replace one, normalizes the name and prints the next step.
// The last test generates every kind of file into a new application, adds the printed lines to its route files and
// bootstrap, and checks the result with tsc and Biome, then serves it.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, describe, test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { Application } from 'mimarjs'
import { createTestApp, type TestApplication } from 'mimarjs/testing'
import type { Workflow } from 'mimarjs/workflow'

const framework = join(import.meta.dirname, '..', '..')
const roots: string[] = []

after(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true })
})

/** A new application folder: the files of the starter that the generated code imports, and nothing else. */
function skeleton(): string {
    const root = mkdtempSync(join(tmpdir(), 'mimar-generators-'))
    roots.push(root)
    const files: Record<string, string> = {
        'package.json': JSON.stringify(
            {
                name: 'app',
                private: true,
                type: 'module',
                exports: {
                    './bootstrap/*': './bootstrap/*.ts',
                    './routes/*': './routes/*.ts',
                    './tests/*': './tests/*.ts',
                    './*': './app/*.ts',
                },
            },
            null,
            4,
        ),
        'tsconfig.json': JSON.stringify(
            {
                compilerOptions: {
                    target: 'es2024',
                    lib: ['es2024', 'esnext.temporal'],
                    module: 'nodenext',
                    moduleResolution: 'nodenext',
                    customConditions: ['mimar-source'],
                    strict: true,
                    exactOptionalPropertyTypes: true,
                    noUncheckedIndexedAccess: true,
                    noImplicitOverride: true,
                    erasableSyntaxOnly: true,
                    verbatimModuleSyntax: true,
                    allowImportingTsExtensions: true,
                    noEmit: true,
                    skipLibCheck: true,
                    types: ['node'],
                    // The framework's own type packages; found by the same path tsc uses for the framework on every platform.
                    typeRoots: [join(framework, 'node_modules', '@types')],
                },
                include: ['app', 'bootstrap', 'routes', 'tests'],
            },
            null,
            4,
        ),
        'tests/setup.ts':
            "import { defineTests } from 'mimarjs/testing'\nimport { app } from 'app/bootstrap/app'\n\nexport const test = defineTests(app)\n",
        'app/providers/app-service-provider.ts':
            "import { defineProvider } from 'mimarjs'\n\nexport const AppServiceProvider = defineProvider({ name: 'app' })\n",
    }
    for (const [file, text] of Object.entries(files)) {
        mkdirSync(dirname(join(root, file)), { recursive: true })
        writeFileSync(join(root, file), text)
    }
    mkdirSync(join(root, 'node_modules'))
    // A junction on Windows, where a directory symlink needs administrator rights; a plain symlink elsewhere.
    symlinkSync(framework, join(root, 'node_modules', 'mimarjs'), 'junction')
    return root
}

async function generatorApp(root: string): Promise<TestApplication> {
    return createTestApp(Application.configure({ basePath: root }).create(), { env: { LOG_CHANNEL: 'null' } })
}

/** The indented lines a generator printed: what to copy into another file. */
function linesToAdd(output: string): string[] {
    return output
        .split('\n')
        .filter((line) => line.startsWith('    '))
        .map((line) => line.slice(4))
}

describe('make:*', () => {
    test('make:handler writes a resource and prints the lines for routes/web.ts', async () => {
        const root = skeleton()
        const instance = await generatorApp(root)
        const result = await instance.command('make:handler photos --resource')
        result.assertSuccessful()
        assert.equal(
            result.output,
            [
                'Created app/http/handlers/photos.ts',
                'Add this to routes/web.ts:',
                '',
                "    import * as photos from 'app/http/handlers/photos'",
                "    route.resource('/photos', photos)",
                '',
            ].join('\n'),
        )
        const file = readFileSync(join(root, 'app/http/handlers/photos.ts'), 'utf8')
        assert.match(file, /^export function index\(_request: HttpRequest\) \{\n {4}return view\(\(\) => html`<h1>Photos<\/h1>`\)\n\}$/m)
        assert.match(
            file,
            /^export function update\(request: HttpRequest<\{ photo: string \}>\) \{\n {4}return redirectRoute\(show, \{ photo: request\.param\('photo'\) \}\)/m,
        )
        for (const action of ['index', 'create', 'store', 'show', 'edit', 'update', 'destroy'])
            assert.match(file, new RegExp(`export function ${action}\\(`))
        await instance.app.close()
    })

    test('never replaces a file, unless --force', async () => {
        const root = skeleton()
        const instance = await generatorApp(root)
        ;(await instance.command('make:handler photos')).assertSuccessful()
        writeFileSync(join(root, 'app/http/handlers/photos.ts'), '// mine\n')
        ;(await instance.command('make:handler photos --resource'))
            .assertExitCode(1)
            .assertErrorOutputContains('app/http/handlers/photos.ts already exists. Pass --force to replace it.')
        assert.equal(readFileSync(join(root, 'app/http/handlers/photos.ts'), 'utf8'), '// mine\n')
        ;(await instance.command('make:handler photos --force')).assertSuccessful()
        assert.notEqual(readFileSync(join(root, 'app/http/handlers/photos.ts'), 'utf8'), '// mine\n')
        await instance.app.close()
    })

    test('names are normalized, whatever case they are typed in', async () => {
        const root = skeleton()
        const instance = await generatorApp(root)
        ;(await instance.command('make:handler BlogPosts --resource'))
            .assertOutputContains('Created app/http/handlers/blog-posts.ts')
            .assertOutputContains("import * as blogPosts from 'app/http/handlers/blog-posts'")
            .assertOutputContains("route.resource('/blog-posts', blogPosts)")
        assert.match(readFileSync(join(root, 'app/http/handlers/blog-posts.ts'), 'utf8'), /HttpRequest<\{ blog_post: string \}>/)
        ;(await instance.command('make:handler posts.comments --resource'))
            .assertOutputContains('Created app/http/handlers/post-comments.ts')
            .assertOutputContains("route.resource('/posts/{post}/comments', postComments)")
        ;(await instance.command('make:handler Admin/Users'))
            .assertOutputContains('Created app/http/handlers/admin/users.ts')
            .assertOutputContains("route.get('/admin/users', users.index)")
        ;(await instance.command('make:middleware EnsureTeamMember'))
            .assertOutputContains('Created app/http/middleware/ensure-team-member.ts')
            .assertOutputContains('.middleware(ensureTeamMember())')
        ;(await instance.command('make:command SendEmails'))
            .assertOutputContains('Created app/console/commands/send-emails.ts')
            .assertOutputContains('Run it: npx mimar app:send-emails')
        ;(await instance.command('make:provider BillingServiceProvider'))
            .assertOutputContains('Created app/providers/billing-service-provider.ts')
            .assertOutputContains('.withProviders([AppServiceProvider, BillingServiceProvider])')
        ;(await instance.command('make:test PostsTest'))
            .assertOutputContains('Created tests/feature/posts.test.ts')
            .assertOutputContains('Run it: npx mimar test tests/feature/posts.test.ts')
        ;(await instance.command('make:test money.test.ts --unit')).assertOutputContains('Created tests/unit/money.test.ts')
        ;(await instance.command('make:event OrderPlaced'))
            .assertOutputContains('Created app/events/order-placed.ts')
            .assertOutputContains('Dispatch it: await OrderPlaced.dispatch({ id: 1 })')
            .assertOutputContains('Listen to it: npx mimar make:listener <name> --event=order-placed')
        ;(await instance.command('make:listener SendReceipt --event=order-placed --queued'))
            .assertOutputContains('Created app/listeners/send-receipt.ts')
            .assertOutputContains('It runs on a worker: npx mimar queue:work')
        ;(await instance.command('make:job PublishPost'))
            .assertOutputContains('Created app/jobs/publish-post.ts')
            .assertOutputContains('Dispatch it: await PublishPost.dispatch({ id: 1 })')
        ;(await instance.command('make:job posts/Publish --name=posts!'))
            .assertExitCode(1)
            .assertErrorOutputContains('"posts!" cannot name a job.')
        ;(await instance.command('make:workflow OnboardUser'))
            .assertOutputContains('Created app/workflows/onboard-user.ts')
            .assertOutputContains('Start it: await OnboardUser.start({ id: 1 })')
        ;(await instance.command('make:workflow users/onboard --name=users!'))
            .assertExitCode(1)
            .assertErrorOutputContains('"users!" cannot name a workflow.')
        ;(await instance.command('make:mail OrderShipped'))
            .assertOutputContains('Created app/mail/order-shipped.ts')
            .assertOutputContains('Send it: await mail.to(user).send(OrderShipped.with({ name: user.name, url }))')
        ;(await instance.command('make:notification InvoicePaid'))
            .assertOutputContains('Created app/notifications/invoice-paid.ts')
            .assertOutputContains("Send it: await notify(user, InvoicePaid.with({ message: 'Hello' }))")
        ;(await instance.command('make:notification invoices/paid --name=invoices!'))
            .assertExitCode(1)
            .assertErrorOutputContains('"invoices!" cannot name a notification.')
        ;(await instance.command('make:feature NewDashboard'))
            .assertOutputContains('Created app/features/new-dashboard.ts')
            .assertOutputContains('Check it: await feature.active(newDashboard)')
        await instance.app.close()
    })

    test('a name that cannot be a file or an export is refused, saying why', async () => {
        const instance = await generatorApp(skeleton())
        ;(await instance.command('make:handler 1photos'))
            .assertExitCode(1)
            .assertErrorOutputContains(
                '"1photos" is not a name a file can have here. Use letters, digits, - and _, starting with a letter, and / for a sub-folder: make:handler photos, make:handler posts.comments.',
            )
        ;(await instance.command('make:handler ../escape'))
            .assertExitCode(1)
            .assertErrorOutputContains('is not a name a file can have here')
        ;(await instance.command('make:handler delete'))
            .assertExitCode(1)
            .assertErrorOutputContains('The name gives the export "delete", which is a reserved word. Choose another name.')
        ;(await instance.command('make:middleware define-middleware'))
            .assertExitCode(1)
            .assertErrorOutputContains('The name gives the export "defineMiddleware", which the file itself imports. Choose another name.')
        ;(await instance.command('make:command send --command=Send'))
            .assertExitCode(1)
            .assertErrorOutputContains('"Send" is not a command name. Use lowercase words with dashes, grouped with colons: emails:send.')
        ;(await instance.command('make:provider provider'))
            .assertExitCode(1)
            .assertErrorOutputContains('Name the provider after what it provides')
        ;(await instance.command('make:test posts --unit --feature'))
            .assertExitCode(1)
            .assertErrorOutputContains('A test is --unit or --feature, not both.')
        await instance.app.close()
    })

    test('make:model writes a model whose table is the name in snake case plus s, and with --migration its migration', async () => {
        const root = skeleton()
        const instance = await generatorApp(root)
        const result = await instance.command('make:model BlogPost --migration')
        result.assertSuccessful()
        const lines = result.output.split('\n')
        assert.deepEqual(lines.slice(0, 2), [
            'Created app/models/blog-post.ts',
            'Its table is blog_posts: the name in snake case, plus s. Pass --table to name another.',
        ])
        assert.match(lines[2]!, /^Created database\/migrations\/\d{4}_\d{2}_\d{2}_\d{6}_create_blog_posts_table\.ts$/)
        assert.equal(lines[3], 'Run it: npx mimar migrate')
        assert.equal(
            readFileSync(join(root, 'app/models/blog-post.ts'), 'utf8'),
            [
                "import { column, Model } from 'mimarjs/model'",
                '',
                "export class BlogPost extends Model('blog_posts', {",
                '    id: column.id(),',
                '    ...column.timestamps(),',
                '}) {}',
                '',
            ].join('\n'),
        )
        assert.match(readFileSync(join(root, lines[2]!.slice('Created '.length)), 'utf8'), /schema\.create\('blog_posts', \(table\) => \{/)
        ;(await instance.command('make:model admin/audit-log --table=audit_trail'))
            .assertSuccessful()
            .assertOutputContains('Created app/models/admin/audit-log.ts')
            .assertOutputContains('Its table is audit_trail.')
            .assertOutputContains('Create the table: npx mimar make:migration create_audit_trail_table')
        assert.match(
            readFileSync(join(root, 'app/models/admin/audit-log.ts'), 'utf8'),
            /export class AuditLog extends Model\('audit_trail', \{/,
        )
        ;(await instance.command('make:model BlogPost'))
            .assertExitCode(1)
            .assertErrorOutputContains('app/models/blog-post.ts already exists. Pass --force to replace it.')
        ;(await instance.command('make:model model'))
            .assertExitCode(1)
            .assertErrorOutputContains('The name gives the export "Model", which the file itself imports. Choose another name.')
        ;(await instance.command('make:model Post --table=posts;drop'))
            .assertExitCode(1)
            .assertErrorOutputContains('"posts;drop" is not a table name. Use letters, digits and _.')
        await instance.app.close()
    })

    test('make:policy writes a policy whose abilities deny until they are written, and make:model --policy one with the model', async () => {
        const root = skeleton()
        const instance = await generatorApp(root)
        ;(await instance.command('make:policy BlogPost'))
            .assertSuccessful()
            .assertOutputContains('Created app/policies/blog-post-policy.ts')
            .assertOutputContains('No model is named BlogPost yet: make it with npx mimar make:model BlogPost')
            .assertOutputContains('Use it in a handler: await authorize(BlogPostPolicy.update, blogPost)')
        assert.equal(
            readFileSync(join(root, 'app/policies/blog-post-policy.ts'), 'utf8'),
            [
                "import { definePolicy } from 'mimarjs/auth'",
                "import type { BlogPost } from 'app/models/blog-post'",
                "import type { User } from 'app/models/user'",
                '',
                '// Each ability answers false, so nobody may, until it says who may: authorize(BlogPostPolicy.update, blogPost).',
                'export const BlogPostPolicy = definePolicy({',
                '    viewAny: (_user: User) => false,',
                '    view: (_user: User, _blogPost: BlogPost) => false,',
                '    create: (_user: User) => false,',
                '    update: (_user: User, _blogPost: BlogPost) => false,',
                '    delete: (_user: User, _blogPost: BlogPost) => false,',
                '})',
                '',
            ].join('\n'),
        )
        ;(await instance.command('make:policy post-policy')).assertSuccessful().assertOutputContains('Created app/policies/post-policy.ts')
        assert.match(readFileSync(join(root, 'app/policies/post-policy.ts'), 'utf8'), /export const PostPolicy = definePolicy\(\{/)
        ;(await instance.command('make:policy User')).assertSuccessful()
        const user = readFileSync(join(root, 'app/policies/user-policy.ts'), 'utf8')
        assert.match(user, /^import type \{ User \} from 'app\/models\/user'$/m)
        assert.match(user, /update: \(_user: User, _model: User\) => false,/)
        ;(await instance.command('make:policy BlogPost'))
            .assertExitCode(1)
            .assertErrorOutputContains('app/policies/blog-post-policy.ts already exists. Pass --force to replace it.')
        ;(await instance.command('make:model Comment --policy'))
            .assertSuccessful()
            .assertOutputContains('Created app/models/comment.ts')
            .assertOutputContains('Created app/policies/comment-policy.ts')
        await instance.app.close()
    })

    test('the generated files pass tsc and Biome once the printed lines are added, and the application runs them', async () => {
        const root = skeleton()
        const instance = await generatorApp(root)
        const web: string[] = []
        const api: string[] = []
        const run = async (line: string) => {
            const result = await instance.command(line)
            result.assertSuccessful()
            return linesToAdd(result.output)
        }
        web.push(...(await run('make:handler photos --resource')))
        web.push(...(await run('make:handler blog-posts --resource')))
        web.push(...(await run('make:handler posts.comments --resource')))
        web.push(...(await run('make:handler admin/users')))
        api.push(...(await run('make:handler videos --resource --api')))
        api.push(...(await run('make:handler status --api')))
        const [middlewareImport, middlewareUse] = await run('make:middleware ensure-team-member')
        const [providerImport, providerUse] = await run('make:provider billing')
        await run('make:command send-emails')
        await run('make:event order-placed')
        await run('make:event orders/shipped --name=orders.shipped')
        await run('make:listener send-receipt --event=order-placed --queued')
        await run('make:listener notify/warehouse --event=orders/shipped')
        await run('make:job publish-post --name=posts.publish')
        await run('make:workflow onboard-user')
        await run('make:workflow users/verify --name=users.verify')
        await run('make:mail order-shipped')
        await run('make:mail invoices/paid --name=invoices.paid')
        await run('make:notification invoice-paid --queued')
        await run('make:notification orders/shipped --name=orders.shipped')
        await run('make:test posts')
        await run('make:test money --unit')
        await run('make:model blog-post --migration')
        await run('make:model user')
        await run('make:policy blog-post')
        await run('make:policy User')
        await run('make:feature new-dashboard')
        await run('make:feature billing/maintenance-banner --global')
        await instance.app.close()

        const routeFile = (lines: string[], extra: string[] = []) => {
            const imports = [...lines.filter((line) => line.startsWith('import')), ...extra]
            const routes = lines.filter((line) => line.startsWith('route.'))
            return `import type { Router } from 'mimarjs/routing'\n${imports.join('\n')}\n\nexport default (route: Router) => {\n${routes.map((line) => `    ${line}`).join('\n')}\n}\n`
        }
        const users = web.indexOf("route.get('/admin/users', users.index)")
        assert.ok(users >= 0 && middlewareUse !== undefined)
        web[users] = `${web[users]}${middlewareUse}`
        mkdirSync(join(root, 'routes'))
        writeFileSync(join(root, 'routes/web.ts'), routeFile(web, [middlewareImport!]))
        writeFileSync(join(root, 'routes/api.ts'), routeFile(api))
        mkdirSync(join(root, 'bootstrap'))
        writeFileSync(
            join(root, 'bootstrap/app.ts'),
            [
                "import { Application } from 'mimarjs'",
                "import { AppServiceProvider } from 'app/providers/app-service-provider'",
                providerImport,
                "import api from 'app/routes/api'",
                "import web from 'app/routes/web'",
                '',
                `export const app = Application.configure({ basePath: \`\${import.meta.dirname}/..\` })`,
                '    .withRouting((routing) => {',
                '        routing.web(web).api(api)',
                '    })',
                `    ${providerUse}`,
                '    .create()',
                '',
            ].join('\n'),
        )

        // Through node and the packages' own scripts: node_modules/.bin holds shell scripts, which Windows cannot run directly.
        const tsc = spawnSync(
            process.execPath,
            [join(framework, 'node_modules', 'typescript', 'bin', 'tsc'), '--noEmit', '-p', join(root, 'tsconfig.json')],
            { encoding: 'utf8' },
        )
        assert.equal(tsc.status, 0, `tsc found errors in the generated application:\n${tsc.stdout}${tsc.stderr}`)
        const generated = [
            'app/http',
            'app/console',
            'app/events',
            'app/features',
            'app/jobs',
            'app/listeners',
            'app/models',
            'app/notifications',
            'app/policies',
            'app/providers/billing-service-provider.ts',
            'app/workflows',
            'tests/feature',
            'tests/unit',
        ].map((path) => join(root, path))
        const biome = spawnSync(
            process.execPath,
            [
                join(framework, 'node_modules', '@biomejs', 'biome', 'bin', 'biome'),
                'check',
                `--config-path=${framework}`,
                '--error-on-warnings',
                '--colors=off',
                ...generated,
            ],
            { encoding: 'utf8' },
        )
        assert.equal(biome.status, 0, `Biome would change the generated files:\n${biome.stdout}${biome.stderr}`)

        const { app } = (await import(pathToFileURL(join(root, 'bootstrap', 'app.ts')).href)) as { app: Application }
        const served = await createTestApp(app, { env: { LOG_CHANNEL: 'null' } })
        ;(await served.get('/photos')).assertOk().assertSee('<h1>Photos</h1>')
        ;(await served.get('/photos/7')).assertOk().assertSee('<h1>Photo 7</h1>')
        ;(await served.post('/photos')).assertRedirect('/photos')
        ;(await served.put('/photos/7')).assertRedirect('/photos/7')
        ;(await served.get('/blog-posts/3/edit')).assertOk().assertSee('<h1>Edit blog post 3</h1>')
        ;(await served.delete('/posts/1/comments/2')).assertRedirect('/posts/1/comments')
        ;(await served.get('/admin/users')).assertOk().assertSee('<h1>Users</h1>')
        ;(await served.post('/api/videos')).assertCreated()
        ;(await served.get('/api/videos/5')).assertOk().assertExactJson({ data: { id: '5' } })
        ;(await served.delete('/api/videos/5')).assertNoContent()
        ;(await served.get('/api/status')).assertOk().assertExactJson({})
        ;(await served.command('app:send-emails')).assertSuccessful().assertOutputContains('Done.')
        assert.ok(app.providers.some((provider) => provider.name === 'billing'))
        ;(await served.command('migrate')).assertSuccessful().assertOutputContains('create_blog_posts_table')
        ;(await served.command('model:show BlogPost')).assertSuccessful().assertOutputContains('Table        blog_posts')
        const { OnboardUser } = (await import(pathToFileURL(join(root, 'app', 'workflows', 'onboard-user.ts')).href)) as {
            OnboardUser: Workflow<{ id: number }, void>
        }
        served.freezeTime()
        const onboarding = await served.runWorkflow(OnboardUser, { id: 1 })
        onboarding.assertSleeping().assertStepRan('first step')
        served.travel('1 day')
        ;(await onboarding.advance()).assertCompleted().assertStepRan('second step')
        await served.app.close()
    })
})
