// The files `make:middleware`, `make:command`, `make:provider`, `make:test` and `make:migration` write.

export function middlewareStub(stub: { readonly name: string }): string {
    return `import { defineMiddleware } from 'mimar/http'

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
    return `import { defineCommand } from 'mimar/console'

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
    return `import { defineProvider } from 'mimar'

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
    return `import { defineMigration, schema } from 'mimar/schema'

export default defineMigration(async () => {
${body}
})
`
}

export function modelStub(stub: { readonly name: string; readonly table: string }): string {
    return `import { column, Model } from 'mimar/model'

export class ${stub.name} extends Model('${stub.table}', {
    id: column.id(),
    ...column.timestamps(),
}) {}
`
}
