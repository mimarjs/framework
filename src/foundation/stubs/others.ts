// The files `make:middleware`, `make:command`, `make:provider`, `make:test` and `make:migration` write.

export function middlewareStub(stub: { readonly name: string }): string {
    return `import { defineMiddleware } from 'mimarjs/http'

export const ${stub.name} = defineMiddleware(
    () => async (request, next) => {
        // Before the handler. Return a response here to stop the request.
        const response = await next(request)
        // After the handler. Change the response, or return another one.
        return response
    },
    '${stub.name}',
)
`
}

export function commandStub(stub: { readonly name: string; readonly command: string; readonly description: string }): string {
    return `import { defineCommand } from 'mimarjs/console'

export const ${stub.name} = defineCommand({
    name: '${stub.command}',
    description: '${stub.description}',
    run({ io }) {
        io.success('Done.')
    },
})
`
}

export function providerStub(stub: { readonly name: string; readonly provider: string }): string {
    return `import { defineProvider } from 'mimarjs'

export const ${stub.name} = defineProvider({
    name: '${stub.provider}',

    /** Bind services here: app.singleton(Service, () => new Service()). Nothing can be resolved yet. */
    register(_app) {},

    /** Runs after every provider has registered: resolve services, run startup checks. */
    boot(_app) {},
})
`
}

export function testStub(stub: { readonly kind: 'feature' | 'unit' }): string {
    if (stub.kind === 'unit') {
        return `import assert from 'node:assert/strict'
import { test } from 'node:test'

test('an example', () => {
    assert.equal(1 + 1, 2)
})
`
    }
    return `import { test } from 'app/tests/setup'

test('the home page answers', async (app) => {
    const response = await app.get('/')
    response.assertOk()
})
`
}

export function migrationStub(stub: { readonly kind: 'create' | 'alter' | 'blank'; readonly table?: string }): string {
    const table = stub.table ?? ''
    const body =
        stub.kind === 'create'
            ? `    await schema.create('${table}', (table) => {
        table.id()
        table.timestamps()
    })`
            : stub.kind === 'alter'
              ? `    await schema.alter('${table}', (table) => {
        //
    })`
              : `    //`
    return `import { defineMigration, schema } from 'mimarjs/schema'

export default defineMigration(async () => {
${body}
})
`
}

export function modelStub(stub: { readonly name: string; readonly table: string }): string {
    return `import { column, Model } from 'mimarjs/model'

export class ${stub.name} extends Model('${stub.table}', {
    id: column.id(),
    ...column.timestamps(),
}) {}
`
}

export function factoryStub(stub: {
    readonly name: string
    readonly model: string
    readonly modelImport: string
    readonly lines: readonly string[]
}): string {
    const body = stub.lines.length === 0 ? ['    // title: fake.sentence(),'] : stub.lines.map((line) => `    ${line}`)
    return `import { defineFactory } from 'mimarjs/factory'
import { ${stub.model} } from '${stub.modelImport}'

export const ${stub.name} = defineFactory(${stub.model}, (fake) => ({
${body.join('\n')}
}))
`
}

export function policyStub(stub: {
    readonly name: string
    readonly model: string
    readonly modelImport: string
    readonly userImport: string
}): string {
    const self = stub.model === 'User'
    const subject = self ? 'model' : stub.model.charAt(0).toLowerCase() + stub.model.slice(1)
    const imports = self
        ? `import type { User } from '${stub.userImport}'`
        : `import type { ${stub.model} } from '${stub.modelImport}'\nimport type { User } from '${stub.userImport}'`
    return `import { definePolicy } from 'mimarjs/auth'
${imports}

// Each ability answers false, so nobody may, until it says who may: authorize(${stub.name}.update, ${subject}).
export const ${stub.name} = definePolicy({
    viewAny: (_user: User) => false,
    view: (_user: User, _${subject}: ${stub.model}) => false,
    create: (_user: User) => false,
    update: (_user: User, _${subject}: ${stub.model}) => false,
    delete: (_user: User, _${subject}: ${stub.model}) => false,
})
`
}

export function seederStub(stub: { readonly name: string }): string {
    return `import { defineSeeder } from 'mimarjs/factory'

export default defineSeeder('${stub.name}', async () => {
    //
})
`
}

export function eventStub(stub: { readonly name: string; readonly event: string }): string {
    return `import { defineEvent } from 'mimarjs/events'

export const ${stub.name} = defineEvent<{ id: number }>('${stub.event}')
`
}

export function listenerStub(stub: {
    readonly name: string
    readonly event: string
    readonly module: string
    readonly queued: boolean
}): string {
    return `import { listen } from 'mimarjs/events'
import { ${stub.event} } from '${stub.module}'

${
    stub.queued
        ? `export const ${stub.name} = listen(
    ${stub.event},
    async (payload) => {
        void payload
    },
    { queue: true },
)`
        : `export const ${stub.name} = listen(${stub.event}, async (payload) => {
    void payload
})`
}
`
}

export function jobStub(stub: { readonly name: string; readonly job: string }): string {
    return `import { defineJob } from 'mimarjs/queue'

export const ${stub.name} = defineJob({
    name: '${stub.job}',
    async handle(payload: { id: number }) {
        void payload
    },
})
`
}

export function workflowStub(stub: { readonly name: string; readonly workflow: string }): string {
    return `import { defineWorkflow } from 'mimarjs/workflow'

// The handler runs from the top on every advance, and each step that has run gives back its stored result. Decide only
// from the input and from what run.* calls give; put queries, mail, HTTP calls and the time in steps.
export const ${stub.name} = defineWorkflow('${stub.workflow}', async (run, input: { id: number }) => {
    const found = await run.step('first step', () => input.id)
    await run.sleep('1 day')
    await run.step('second step', () => {
        void found
    })
})
`
}

export function mailStub(stub: { readonly name: string; readonly mail: string | null; readonly subject: string }): string {
    return `import { button, defineMail, mailLayout } from 'mimarjs/mail'
import { html } from 'mimarjs/view'

export const ${stub.name} = defineMail({
${stub.mail === null ? '' : `    name: '${stub.mail}',\n`}    subject: '${stub.subject}',
    view: (data: { name: string; url: string }) =>
        mailLayout(html\`
            <h1>Hello ${'$'}{data.name}</h1>
            <p>Write the message here.</p>
            ${'$'}{button(data.url, 'Open it')}
        \`),
})
`
}

export function notificationStub(stub: { readonly name: string; readonly notification: string | null; readonly queued: boolean }): string {
    return `import { defineNotification } from 'mimarjs/notification'

export const ${stub.name} = defineNotification({
${stub.notification === null ? '' : `    name: '${stub.notification}',\n`}    via: ['database'],
    database: (_recipient, data: { message: string }) => ({ message: data.message }),
${stub.queued ? '    queue: true,\n' : ''}})
`
}

export function featureStub(stub: { readonly name: string; readonly feature: string; readonly userImport: string | null }): string {
    if (stub.userImport === null) {
        return `import { defineFeature } from 'mimarjs/feature'

// One value for the whole application. It is decided on the first check and stored.
export const ${stub.name} = defineFeature('${stub.feature}', () => false)
`
    }
    return `import { defineFeature } from 'mimarjs/feature'
import type { User } from '${stub.userImport}'

// Decided once for each user, on their first check, and stored: return true for those who get it.
export const ${stub.name} = defineFeature('${stub.feature}', (_user: User) => false)
`
}
