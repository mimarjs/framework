// The make:* generators. Each writes one file from a stub in ./stubs (make:model --migration two) and follows the
// same rules: it never replaces a file unless given --force, never edits another file, and prints the exact lines to
// add where a second file must change. Names are normalized: the file name in kebab case, the export in camel case (a
// class-like value, such as a provider or a model, in Pascal case), whatever case the name was typed in.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { arg, defineCommand, flag, type Io } from '../console/index.ts'
import { MimarError } from '../errors/index.ts'
import { currentApplication } from '../scope/index.ts'
import { camel, kebab, snake, studly } from '../str/index.ts'
import type { Application } from './application.ts'
import { type HandlerStub, handlerStub } from './stubs/handler.ts'
import { displayName, type RuntimeModel, relationKeys, relationsOf } from '../model/index.ts'
import {
    commandStub,
    eventStub,
    factoryStub,
    jobStub,
    listenerStub,
    mailStub,
    featureStub,
    notificationStub,
    middlewareStub,
    migrationStub,
    modelStub,
    policyStub,
    providerStub,
    seederStub,
    testStub,
    workflowStub,
} from './stubs/others.ts'

function app(): Application {
    return currentApplication('a make: command') as Application
}

/** Words that cannot name an export or an import. */
const reservedWords: readonly string[] = Object.freeze(
    (
        'await break case catch class const continue debugger default delete do else enum export extends false finally for ' +
        'function if implements import in instanceof interface let new null package private protected public return static ' +
        'super switch this throw true try typeof var void while with yield'
    ).split(' '),
)

const segmentPattern = /^[A-Za-z][A-Za-z0-9_-]*$/

/** Why a generator stops without writing: printed as the command's error, with exit code 1. */
export class Refusal extends MimarError {
    constructor(message: string) {
        super('E_GENERATOR_REFUSED', message)
    }
}

interface Name {
    /** Sub-folders, in kebab case: `admin` for `Admin/Users`. */
    readonly folders: readonly string[]
    /** The name itself in kebab case; for a nested handler, one entry per level (`posts`, `comments`). */
    readonly parts: readonly string[]
}

/** Splits and checks a name typed on the command line: `photos`, `BlogPosts`, `admin/users`, `posts.comments`. */
function parseName(input: string, options: { nested?: boolean; example: string }): Name {
    const segments = input.split('/')
    const last = segments.pop() ?? ''
    const parts = options.nested ? last.split('.') : [last]
    if ([...segments, ...parts].some((segment) => !segmentPattern.test(segment))) {
        throw new Refusal(
            `"${input}" is not a name a file can have here. Use letters, digits, - and _, starting with a letter, and / for a sub-folder: ${options.example}.`,
        )
    }
    return { folders: segments.map(kebab), parts: parts.map(kebab) }
}

function identifier(name: string, taken: readonly string[] = []): string {
    if (reservedWords.includes(name) || taken.includes(name)) {
        throw new Refusal(
            `The name gives the export "${name}", which ${taken.includes(name) ? 'the file itself imports' : 'is a reserved word'}. Choose another name.`,
        )
    }
    return name
}

/** The rule the router uses for a resource's parameter: the word without a final "s". The framework never pluralizes. */
function singular(word: string): string {
    return word.endsWith('s') && word.length > 1 ? word.slice(0, -1) : word
}

function sentence(kebabName: string): string {
    const text = kebabName.replaceAll('-', ' ')
    return text.charAt(0).toUpperCase() + text.slice(1)
}

/** Writes the file, refusing to replace one unless `force`. Returns the path relative to the application root. */
export function write(relative: string, text: string, force: boolean): string {
    const file = app().path(...relative.split('/'))
    mkdirSync(dirname(file), { recursive: true })
    try {
        writeFileSync(file, text, { flag: force ? 'w' : 'wx' })
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Refusal(`${relative} already exists. Pass --force to replace it.`)
        throw error
    }
    return relative
}

/** Prints what was created and the lines to add elsewhere, indented so they can be copied as they are. */
function report(io: Io, created: string, where: string, lines: readonly string[]): void {
    io.line(`Created ${created}`)
    io.line(`${where}:`)
    io.newLine()
    for (const line of lines) io.line(line === '' ? '' : `    ${line}`)
}

/** Runs a generator, turning a refusal into an error message and exit code 1. */
export function generate(io: Io, work: () => void): number | undefined {
    try {
        work()
        return undefined
    } catch (error) {
        if (!(error instanceof Refusal)) throw error
        io.error(error.message)
        return 1
    }
}

const force = flag.boolean('Replace the file if it already exists.')

const makeHandler = defineCommand({
    name: 'make:handler',
    description: 'Create a handler file in app/http/handlers: a page, or with --resource the seven resource actions.',
    args: { name: arg.string('The resource, as in its path: photos, blog-posts, admin/users, posts.comments (nested).') },
    flags: {
        resource: flag.boolean('Write the resource actions: index, create, store, show, edit, update and destroy.'),
        api: flag.boolean('Answer JSON, for routes/api.ts. With --resource, leaves out create and edit, which show forms.'),
        force,
    },
    run({ args, flags, io }) {
        return generate(io, () => {
            const name = parseName(args.name, { nested: true, example: 'make:handler photos, make:handler posts.comments' })
            const own = name.parts.at(-1)!
            const parents = name.parts.slice(0, -1)
            const base = [...parents.map(singular), own].join('-')
            const exported = identifier(camel(base))
            let path = name.folders.map((folder) => `/${folder}`).join('')
            for (const parent of parents) path += `/${parent}/{${snake(singular(parent))}}`
            path += `/${own}`
            const stub: HandlerStub = {
                kind: flags.resource ? (flags.api ? 'api' : 'resource') : flags.api ? 'endpoint' : 'page',
                path,
                parents: parents.map((parent) => snake(singular(parent))),
                parameter: snake(singular(own)),
                title: sentence(own),
                singular: singular(own).replaceAll('-', ' '),
            }
            const module = `app/http/handlers/${[...name.folders, base].join('/')}`
            const created = write(`${module}.ts`, handlerStub(stub), flags.force)
            report(io, created, `Add this to routes/${flags.api ? 'api' : 'web'}.ts`, [
                `import * as ${exported} from '${module}'`,
                flags.resource ? `route.resource('${path}', ${exported})` : `route.get('${path}', ${exported}.index)`,
            ])
        })
    },
})

const makeMiddleware = defineCommand({
    name: 'make:middleware',
    description: 'Create a middleware in app/http/middleware.',
    args: { name: arg.string('The middleware: ensure-team-member, EnsureTeamMember.') },
    flags: { force },
    run({ args, flags, io }) {
        return generate(io, () => {
            const name = parseName(args.name, { example: 'make:middleware ensure-team-member' })
            const base = name.parts[0]!
            const exported = identifier(camel(base), ['defineMiddleware'])
            const module = `app/http/middleware/${[...name.folders, base].join('/')}`
            const created = write(`${module}.ts`, middlewareStub({ name: exported }), flags.force)
            report(io, created, "Add it to a route, a group, or a route file's middleware", [
                `import { ${exported} } from '${module}'`,
                `.middleware(${exported}())`,
            ])
        })
    },
})

const makeCommand = defineCommand({
    name: 'make:command',
    description: 'Create a console command in app/console/commands.',
    args: { name: arg.string('The file: send-emails, SendEmails.') },
    flags: {
        command: flag.string('The name the command is run by (default: app:<name>).').optional(),
        force,
    },
    run({ args, flags, io }) {
        return generate(io, () => {
            const name = parseName(args.name, { example: 'make:command send-emails' })
            const base = name.parts[0]!
            const exported = identifier(camel(base), ['defineCommand'])
            const command = flags.command ?? `app:${base}`
            if (!/^[a-z][a-z0-9-]*(:[a-z0-9][a-z0-9-]*)*$/.test(command)) {
                throw new Refusal(`"${command}" is not a command name. Use lowercase words with dashes, grouped with colons: emails:send.`)
            }
            const module = `app/console/commands/${[...name.folders, base].join('/')}`
            const created = write(`${module}.ts`, commandStub({ name: exported, command, description: `${sentence(base)}.` }), flags.force)
            io.line(`Created ${created}`)
            io.line(`Commands in app/console/commands are found when the application starts. Run it: npx mimar ${command}`)
        })
    },
})

const makeProvider = defineCommand({
    name: 'make:provider',
    description: 'Create a service provider in app/providers.',
    args: { name: arg.string('The provider: billing, Billing, BillingServiceProvider.') },
    flags: { force },
    run({ args, flags, io }) {
        return generate(io, () => {
            const name = parseName(args.name, { example: 'make:provider billing' })
            const base = name.parts[0]!.replace(/-?service-provider$|-?provider$/, '')
            if (base === '') throw new Refusal('Name the provider after what it provides: make:provider billing.')
            const exported = `${studly(base)}ServiceProvider`
            const module = `app/providers/${[...name.folders, `${base}-service-provider`].join('/')}`
            const created = write(`${module}.ts`, providerStub({ name: exported, provider: base }), flags.force)
            report(io, created, 'Add it to .withProviders([...]) in bootstrap/app.ts', [
                `import { ${exported} } from '${module}'`,
                `.withProviders([AppServiceProvider, ${exported}])`,
            ])
        })
    },
})

const makeTest = defineCommand({
    name: 'make:test',
    description: 'Create a test in tests/feature (through the application), or with --unit in tests/unit.',
    args: { name: arg.string('The test file: posts, PostsTest, admin/users.') },
    flags: {
        unit: flag.boolean('A unit test, with node:test alone.'),
        feature: flag.boolean('A feature test, through the application (the default).'),
        force,
    },
    run({ args, flags, io }) {
        return generate(io, () => {
            if (flags.unit && flags.feature) throw new Refusal('A test is --unit or --feature, not both.')
            const name = parseName(args.name.replace(/\.test(\.ts)?$|\.ts$/, ''), { example: 'make:test posts' })
            const base = name.parts[0]!.replace(/-test$/, '')
            const kind = flags.unit ? 'unit' : 'feature'
            const file = `tests/${kind}/${[...name.folders, base].join('/')}.test.ts`
            const created = write(file, testStub({ kind }), flags.force)
            io.line(`Created ${created}`)
            io.line(`Run it: npx mimar test ${created}`)
        })
    },
})

/**
 * What a migration's name says it does, as Laravel reads it: `create_posts_table` creates `posts`;
 * `add_slug_to_posts_table` (or `…_from_…`, `…_in_…`) changes `posts`. The `_table` suffix is optional.
 */
export function guessMigration(name: string): { kind: 'create' | 'alter'; table: string } | null {
    const create = /^create_(\w+?)(?:_table)?$/.exec(name)
    if (create !== null) return { kind: 'create', table: create[1]! }
    const change = /.+_(?:to|from|in)_(\w+?)(?:_table)?$/.exec(name)
    if (change !== null) return { kind: 'alter', table: change[1]! }
    return null
}

const makeMigration = defineCommand({
    name: 'make:migration',
    description:
        'Create a migration in database/migrations. From the name it guesses the table: create_posts_table, add_slug_to_posts_table.',
    args: { name: arg.string('What the migration does, in snake case: create_posts_table, add_slug_to_posts_table.') },
    flags: {
        create: flag.string('The table it creates (instead of the guess from the name).').optional(),
        table: flag.string('The table it changes (instead of the guess from the name).').optional(),
    },
    run({ args, flags, io }) {
        return generate(io, () => {
            const application = app()
            const folder = application.migrationsFolder
            if (folder === false) {
                throw new Refusal(
                    'Migrations are not discovered in this application (withDiscovery({ migrations: false })), so a new one would never run.',
                )
            }
            if (flags.create !== undefined && flags.table !== undefined) throw new Refusal('A migration is --create or --table, not both.')
            const name = snake(args.name.replace(/\.ts$/, ''))
            if (!/^[a-z][a-z0-9_]*$/.test(name)) {
                throw new Refusal(
                    `"${args.name}" cannot name a migration. Describe what it does in words: make:migration create_posts_table.`,
                )
            }
            const table = flags.create ?? flags.table
            if (table !== undefined && !/^[A-Za-z_][A-Za-z0-9_.]*$/.test(table)) {
                throw new Refusal(`"${table}" is not a table name. Use letters, digits and _.`)
            }
            const guess = guessMigration(name)
            const stub =
                flags.create !== undefined
                    ? migrationStub({ kind: 'create', table: flags.create })
                    : flags.table !== undefined
                      ? migrationStub({ kind: 'alter', table: flags.table })
                      : guess !== null
                        ? migrationStub(guess)
                        : migrationStub({ kind: 'blank' })
            io.line(`Created ${write(migrationFile(application, folder, name), stub, false)}`)
            io.line('Run it: npx mimar migrate')
        })
    },
})

/** The path of a new migration, named after the current second so that it runs after the others. */
export function migrationFile(application: Application, folder: string, name: string): string {
    const now = application.clock.now().toZonedDateTimeISO(application.timeZone)
    const pad = (value: number, length = 2) => String(value).padStart(length, '0')
    const stamp = `${pad(now.year, 4)}_${pad(now.month)}_${pad(now.day)}_${pad(now.hour)}${pad(now.minute)}${pad(now.second)}`
    const file = `${folder.replace(/\/+$/, '')}/${stamp}_${name}.ts`
    if (existsSync(application.path(...file.split('/')))) {
        throw new Refusal(`${file} already exists: a migration of that name was made this second. Run the command again.`)
    }
    return file
}

const makeModel = defineCommand({
    name: 'make:model',
    description: 'Create a model in app/models. Its table is the name in snake case plus s (blog_posts), unless --table names it.',
    args: { name: arg.string('The model, as its class is named: Post, BlogPost, blog-post.') },
    flags: {
        table: flag.string('The table (instead of the name in snake case plus s).').optional(),
        migration: flag.boolean('Also create the migration that creates the table.'),
        policy: flag.boolean("Also create the model's policy in app/policies."),
        force,
    },
    run({ args, flags, io }) {
        return generate(io, () => {
            const application = app()
            const name = parseName(args.name.replace(/\.ts$/, ''), { example: 'make:model BlogPost' })
            const base = name.parts[0]!
            const exported = identifier(studly(base), ['Model'])
            const table = flags.table ?? `${snake(base)}s`
            if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(table)) throw new Refusal(`"${table}" is not a table name. Use letters, digits and _.`)
            const migrations = application.migrationsFolder
            if (flags.migration && migrations === false) {
                throw new Refusal(
                    'Migrations are not discovered in this application (withDiscovery({ migrations: false })), so --migration would write one that never runs.',
                )
            }
            const migration =
                flags.migration && migrations !== false
                    ? migrationFile(application, migrations, `create_${table.toLowerCase()}_table`)
                    : undefined
            const folder = (application.modelsFolder || 'app/models').replace(/\/+$/, '')
            const created = write(`${[folder, ...name.folders, base].join('/')}.ts`, modelStub({ name: exported, table }), flags.force)
            io.line(`Created ${created}`)
            io.line(
                flags.table === undefined
                    ? `Its table is ${table}: the name in snake case, plus s. Pass --table to name another.`
                    : `Its table is ${table}.`,
            )
            if (application.modelsFolder === false) {
                io.line(
                    'Models are not discovered in this application, so the boot checks will not see it until it is added with app.add().',
                )
            }
            if (migration !== undefined) {
                io.line(`Created ${write(migration, migrationStub({ kind: 'create', table }), false)}`)
                io.line('Run it: npx mimar migrate')
            } else io.line(`Create the table: npx mimar make:migration create_${table.toLowerCase()}_table`)
            if (flags.policy) io.line(`Created ${writePolicy(application, exported, name, false).created}`)
        })
    },
})

/** A definition line for a column the model needs, from its kind and name: `title: fake.sentence(4),`. */
function fakeFor(property: string, model: RuntimeModel): string | null {
    const { options } = model.columns[property]!
    const named = (pattern: RegExp) => pattern.test(property)
    switch (options.kind) {
        case 'string':
            if (named(/email/i)) return 'fake.unique.email()'
            if (named(/slug/i)) return 'fake.unique.slug()'
            if (named(/url|link|website/i)) return 'fake.url()'
            if (named(/phone/i)) return 'fake.phone()'
            if (named(/^(name|fullName)$/)) return 'fake.name()'
            if (named(/firstName/)) return 'fake.firstName()'
            if (named(/lastName/)) return 'fake.lastName()'
            if (named(/user(name)?$/i)) return 'fake.unique.username()'
            if (named(/company/i)) return 'fake.company()'
            if (named(/address/i)) return 'fake.address()'
            if (named(/title|subject|headline/i)) return 'fake.sentence(4)'
            return 'fake.words(3)'
        case 'text':
            return 'fake.paragraph()'
        case 'integer':
        case 'bigint':
        case 'float':
            return 'fake.number(1, 1000)'
        case 'decimal':
            return 'fake.decimal(1, 1000)'
        case 'boolean':
            return 'fake.boolean()'
        case 'enum':
            return `fake.pick([${(options.values ?? []).map((value) => `'${value.replaceAll("'", "\\'")}'`).join(', ')}])`
        case 'json':
            return '{}'
        case 'timestamp':
            return 'fake.past()'
        case 'date':
            return 'fake.pastDate()'
        case 'time':
            return "fake.past().toZonedDateTimeISO('UTC').toPlainTime()"
        case 'password':
            return 'fake.password()'
        case 'encrypted':
            return 'fake.words(3)'
        case 'uuid':
            return 'fake.uuid()'
        case 'ulid':
            return 'fake.ulid()'
        case 'binary':
            return 'new Uint8Array()'
        case 'vector':
            return `new Float32Array(${options.dimensions ?? 0})`
        case 'id':
        case 'foreignId':
            return null
    }
}

/** The definition of a factory for `model`: a line for each column `create` needs, except the parents' keys. */
function definitionLines(model: RuntimeModel): string[] {
    const parentKeys = new Set<string>()
    for (const [name, relation] of Object.entries(relationsOf(model))) {
        if (relation.kind !== 'belongsTo') continue
        const keys = relationKeys(model, name, relation, relation.related() as RuntimeModel)
        if (keys.kind === 'belongsTo') parentKeys.add(keys.foreignKey)
    }
    const lines: string[] = []
    for (const [property, declaration] of Object.entries(model.columns)) {
        const { nullable, hasDefault, generated } = declaration.options
        if (nullable || hasDefault || generated !== undefined || parentKeys.has(property)) continue
        const value = fakeFor(property, model)
        lines.push(value === null ? `// ${property}: a key the factory cannot make up,` : `${property}: ${value},`)
    }
    return lines
}

/** Where `app/...` imports a model from: the file discovery found it in, else where make:model would put it. */
function modelImport(
    application: Application,
    modelName: string,
    path: readonly string[],
): { model: RuntimeModel | undefined; from: string } {
    const model = application.models.find((each) => displayName(each) === modelName)
    const source = model === undefined ? undefined : application.modelSource(model)
    const from =
        source?.endsWith('.ts') && source.startsWith('app/')
            ? source.slice(0, -3)
            : `app/${(application.modelsFolder || 'app/models').replace(/^app\//, '').replace(/\/+$/, '')}/${path.join('/')}`
    return { model, from }
}

/** Writes `app/policies/<model>-policy.ts` for the model `modelName`. Returns the file and the policy's name. */
function writePolicy(application: Application, modelName: string, name: Name, force: boolean): { created: string; exported: string } {
    const base = name.parts[0]!
    const exported = identifier(`${modelName}Policy`, ['definePolicy', modelName, 'User'])
    const created = write(
        `app/policies/${[...name.folders, base].join('/')}-policy.ts`,
        policyStub({
            name: exported,
            model: modelName,
            modelImport: modelImport(application, modelName, [...name.folders, base]).from,
            userImport: modelImport(application, 'User', ['user']).from,
        }),
        force,
    )
    return { created, exported }
}

const makePolicy = defineCommand({
    name: 'make:policy',
    description: "Create a model's policy in app/policies, with the abilities viewAny, view, create, update and delete.",
    args: { model: arg.string('The model the policy is for: Post, BlogPost.') },
    flags: { force },
    run({ args, flags, io }) {
        return generate(io, () => {
            const application = app()
            const typed = args.model.replace(/\.ts$/, '').replace(/-?policy$/i, '')
            const name = parseName(typed, { example: 'make:policy Post' })
            const modelName = identifier(studly(name.parts[0]!), ['definePolicy'])
            const { created, exported } = writePolicy(application, modelName, name, flags.force)
            io.line(`Created ${created}`)
            if (modelImport(application, modelName, []).model === undefined)
                io.line(`No model is named ${modelName} yet: make it with npx mimar make:model ${modelName}`)
            io.line(`Use it in a handler: await authorize(${exported}.update, ${modelName === 'User' ? 'user' : camel(name.parts[0]!)})`)
        })
    },
})

const makeFactory = defineCommand({
    name: 'make:factory',
    description: "Create a model's factory in database/factories, with a fake value for each column the model needs.",
    args: { model: arg.string('The model: Post, BlogPost.') },
    flags: { force },
    run({ args, flags, io }) {
        return generate(io, () => {
            const application = app()
            const name = parseName(args.model.replace(/\.ts$/, ''), { example: 'make:factory Post' })
            const base = name.parts[0]!
            const modelName = identifier(studly(base), ['defineFactory'])
            const { model, from } = modelImport(application, modelName, [...name.folders, base])
            const exported = identifier(`${camel(base)}s`, ['defineFactory', modelName])
            const lines = model === undefined ? [] : definitionLines(model)
            const created = write(
                `database/factories/${[...name.folders, base].join('/')}.ts`,
                factoryStub({ name: exported, model: modelName, modelImport: from, lines }),
                flags.force,
            )
            io.line(`Created ${created}`)
            if (model === undefined) io.line(`No model is named ${modelName} yet: fill in the definition once it has columns.`)
            io.line(`Use it: await ${exported}.create(), or ${exported}.count(3).create()`)
        })
    },
})

const makeSeeder = defineCommand({
    name: 'make:seeder',
    description: 'Create a seeder in database/seeders. The one named database is what db:seed runs.',
    args: { name: arg.string('The seeder: database, DemoContent, demo-content.') },
    flags: { force },
    run({ args, flags, io }) {
        return generate(io, () => {
            const name = parseName(args.name.replace(/\.ts$/, ''), { example: 'make:seeder demo-content' })
            const base = name.parts[0]!.replace(/-seeder$/, '') || 'database'
            const created = write(`database/seeders/${[...name.folders, base].join('/')}.ts`, seederStub({ name: base }), flags.force)
            io.line(`Created ${created}`)
            io.line(`Run it: npx mimar db:seed${base === 'database' ? '' : ` ${base}`}`)
            if (base !== 'database')
                io.line(
                    `Or from the database seeder: await seed(${identifier(camel(base))}), importing it from app/${created.slice(0, -3)}`,
                )
        })
    },
})

/** The name a job or an event is known by: `orders.placed`, from the path typed (`orders/placed`) unless --name gives it. */
function definitionName(given: string | undefined, name: Name, kind: string): string {
    const chosen = given ?? [...name.folders, name.parts[0]!].join('.')
    if (!/^[A-Za-z0-9][\w.:-]*$/.test(chosen)) {
        throw new Refusal(`"${chosen}" cannot name ${kind}. Use letters, digits, ".", ":", "-" and "_": orders.placed.`)
    }
    return chosen
}

const makeEvent = defineCommand({
    name: 'make:event',
    description: 'Create an event in app/events.',
    args: { name: arg.string('The file: order-placed, OrderPlaced, orders/placed.') },
    flags: {
        name: flag.string("The event's name (default: the path, with dots: order-placed).").optional(),
        force,
    },
    run({ args, flags, io }) {
        return generate(io, () => {
            const name = parseName(args.name, { example: 'make:event order-placed' })
            const base = name.parts[0]!
            const exported = identifier(studly(base), ['defineEvent'])
            const event = definitionName(flags.name, name, 'an event')
            const file = [...name.folders, base].join('/')
            const created = write(`app/events/${file}.ts`, eventStub({ name: exported, event }), flags.force)
            io.line(`Created ${created}`)
            io.line(`Events in app/events are found when the application starts. Dispatch it: await ${exported}.dispatch({ id: 1 })`)
            io.line(`Listen to it: npx mimar make:listener <name> --event=${file}`)
        })
    },
})

const makeListener = defineCommand({
    name: 'make:listener',
    description: 'Create a listener of an event in app/listeners.',
    args: { name: arg.string('The file: send-receipt, SendReceipt.') },
    flags: {
        event: flag.string("The event's file in app/events: order-placed, orders/placed."),
        queued: flag.boolean('Run the listener on a worker, as a job.'),
        force,
    },
    run({ args, flags, io }) {
        return generate(io, () => {
            const name = parseName(args.name, { example: 'make:listener send-receipt --event=order-placed' })
            const event = parseName(flags.event.replace(/^app\/events\//, '').replace(/\.ts$/, ''), {
                example: 'make:listener send-receipt --event=order-placed',
            })
            const base = name.parts[0]!
            const eventExport = identifier(studly(event.parts[0]!), ['listen'])
            const exported = identifier(camel(base), ['listen', eventExport])
            const module = `app/events/${[...event.folders, event.parts[0]!].join('/')}`
            const created = write(
                `app/listeners/${[...name.folders, base].join('/')}.ts`,
                listenerStub({ name: exported, event: eventExport, module, queued: flags.queued }),
                flags.force,
            )
            io.line(`Created ${created}`)
            io.line(
                flags.queued
                    ? 'Listeners in app/listeners are found when the application starts. It runs on a worker: npx mimar queue:work'
                    : 'Listeners in app/listeners are found when the application starts.',
            )
        })
    },
})

const makeJob = defineCommand({
    name: 'make:job',
    description: 'Create a job in app/jobs.',
    args: { name: arg.string('The file: publish-post, PublishPost, posts/publish.') },
    flags: {
        name: flag.string("The job's name, stored with each queued job (default: the path, with dots: publish-post).").optional(),
        force,
    },
    run({ args, flags, io }) {
        return generate(io, () => {
            const name = parseName(args.name, { example: 'make:job publish-post' })
            const base = name.parts[0]!
            const exported = identifier(studly(base), ['defineJob'])
            const job = definitionName(flags.name, name, 'a job')
            const created = write(`app/jobs/${[...name.folders, base].join('/')}.ts`, jobStub({ name: exported, job }), flags.force)
            io.line(`Created ${created}`)
            io.line(`Jobs in app/jobs are found when the application starts. Dispatch it: await ${exported}.dispatch({ id: 1 })`)
        })
    },
})

const makeWorkflow = defineCommand({
    name: 'make:workflow',
    description: 'Create a workflow in app/workflows.',
    args: { name: arg.string('The file: onboard-user, OnboardUser, users/onboard.') },
    flags: {
        name: flag.string("The workflow's name, stored with each run (default: the path, with dots: users.onboard).").optional(),
        force,
    },
    run({ args, flags, io }) {
        return generate(io, () => {
            const name = parseName(args.name, { example: 'make:workflow onboard-user' })
            const base = name.parts[0]!
            const exported = identifier(studly(base), ['defineWorkflow'])
            const workflow = definitionName(flags.name, name, 'a workflow')
            const created = write(
                `app/workflows/${[...name.folders, base].join('/')}.ts`,
                workflowStub({ name: exported, workflow }),
                flags.force,
            )
            io.line(`Created ${created}`)
            io.line(`Workflows in app/workflows are found when the application starts. Start it: await ${exported}.start({ id: 1 })`)
        })
    },
})

const makeMail = defineCommand({
    name: 'make:mail',
    description: 'Create a mailable in app/mail.',
    args: { name: arg.string('The file: order-shipped, OrderShipped, orders/shipped.') },
    flags: {
        name: flag.string("The mailable's name, which queued mail keeps when the file moves (default: the file and export).").optional(),
        force,
    },
    run({ args, flags, io }) {
        return generate(io, () => {
            const name = parseName(args.name, { example: 'make:mail order-shipped' })
            const base = name.parts[0]!
            const exported = identifier(studly(base), ['defineMail', 'mailLayout', 'button', 'html'])
            const mail = flags.name === undefined ? null : definitionName(flags.name, name, 'a mailable')
            const words = kebab(base).replace(/-/g, ' ')
            const subject = `${words.charAt(0).toUpperCase()}${words.slice(1)}`
            const created = write(
                `app/mail/${[...name.folders, base].join('/')}.ts`,
                mailStub({ name: exported, mail, subject }),
                flags.force,
            )
            io.line(`Created ${created}`)
            io.line(
                `Mailables in app/mail are found when the application starts. Send it: await mail.to(user).send(${exported}.with({ name: user.name, url }))`,
            )
        })
    },
})

const makeNotification = defineCommand({
    name: 'make:notification',
    description: 'Create a notification in app/notifications.',
    args: { name: arg.string('The file: invoice-paid, InvoicePaid, invoices/paid.') },
    flags: {
        name: flag
            .string(
                "The notification's name, stored with its rows and kept by queued deliveries when the file moves (default: the export).",
            )
            .optional(),
        queued: flag.boolean('Deliver it on a queue worker, each recipient and channel as its own job.'),
        force,
    },
    run({ args, flags, io }) {
        return generate(io, () => {
            const name = parseName(args.name, { example: 'make:notification invoice-paid' })
            const base = name.parts[0]!
            const exported = identifier(studly(base), ['defineNotification'])
            const notification = flags.name === undefined ? null : definitionName(flags.name, name, 'a notification')
            const created = write(
                `app/notifications/${[...name.folders, base].join('/')}.ts`,
                notificationStub({ name: exported, notification, queued: flags.queued }),
                flags.force,
            )
            io.line(`Created ${created}`)
            io.line(
                `Notifications in app/notifications are found when the application starts. Send it: await notify(user, ${exported}.with({ message: 'Hello' }))`,
            )
        })
    },
})

const makeFeature = defineCommand({
    name: 'make:feature',
    description: 'Create a feature flag in app/features.',
    args: { name: arg.string('The file: new-dashboard, NewDashboard, billing/new-invoices.') },
    flags: {
        name: flag.string('The name its values are stored under (default: the path, with dots: billing.new-invoices).').optional(),
        global: flag.boolean('One value for the whole application, instead of one for each user.'),
        force,
    },
    run({ args, flags, io }) {
        return generate(io, () => {
            const name = parseName(args.name, { example: 'make:feature new-dashboard' })
            const base = name.parts[0]!
            const exported = identifier(camel(base), ['defineFeature', 'User'])
            const stored = definitionName(flags.name, name, 'a feature')
            const created = write(
                `app/features/${[...name.folders, base].join('/')}.ts`,
                featureStub({
                    name: exported,
                    feature: stored,
                    userImport: flags.global ? null : modelImport(app(), 'User', ['user']).from,
                }),
                flags.force,
            )
            io.line(`Created ${created}`)
            io.line(`Features in app/features are found when the application starts. Check it: await feature.active(${exported})`)
        })
    },
})

export const generators = Object.freeze([
    makeHandler,
    makeMiddleware,
    makeCommand,
    makeProvider,
    makeTest,
    makeMigration,
    makeModel,
    makeFactory,
    makeSeeder,
    makePolicy,
    makeEvent,
    makeListener,
    makeJob,
    makeWorkflow,
    makeMail,
    makeNotification,
    makeFeature,
])
