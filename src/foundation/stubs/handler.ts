// The file `make:handler` writes: one page (web) or endpoint (API), a web resource with the seven actions, or an API
// resource with the five that have no form.

export interface HandlerStub {
    readonly kind: 'page' | 'endpoint' | 'resource' | 'api'
    /** The route path: `/photos`, `/posts/{post}/comments`. */
    readonly path: string
    /** The parameters the path already has, in order (`post` for `/posts/{post}/comments`). */
    readonly parents: readonly string[]
    /** The resource's own parameter, for show, edit, update and destroy: `photo`. */
    readonly parameter: string
    /** For headings: `Photos`. */
    readonly title: string
    /** For headings: `photo`. */
    readonly singular: string
}

function request(names: readonly string[], used: boolean): string {
    const name = used ? 'request' : '_request'
    if (names.length === 0) return `${name}: HttpRequest`
    return `${name}: HttpRequest<{ ${names.map((parameter) => `${parameter}: string`).join('; ')} }>`
}

function params(names: readonly string[]): string {
    return `{ ${names.map((parameter) => `${parameter}: request.param('${parameter}')`).join(', ')} }`
}

function action(route: string, signature: string, body: string): string {
    return `/** ${route} */\nexport function ${signature} {\n    return ${body}\n}\n`
}

export function handlerStub(stub: HandlerStub): string {
    const { path, parents, parameter, title, singular } = stub
    const member = `${path}/{${parameter}}`
    const own = [...parents, parameter]
    const heading = (text: string) => `view(() => html\`<h1>${text}</h1>\`)`
    const redirectTo = (target: string, names: readonly string[]) =>
        names.length === 0 ? `redirectRoute(${target})` : `redirectRoute(${target}, ${params(names)})`

    switch (stub.kind) {
        case 'page':
            return [
                "import { type HttpRequest, view } from 'mimarjs/http'\nimport { html } from 'mimarjs/view'\n",
                action(`GET ${path}`, `index(${request(parents, false)})`, heading(title)),
            ].join('\n')
        case 'endpoint':
            return [
                "import { type HttpRequest, json } from 'mimarjs/http'\n",
                action(`GET ${path}`, `index(${request(parents, false)})`, 'json({})'),
            ].join('\n')
        case 'api':
            return [
                "import { created, type HttpRequest, json, noContent } from 'mimarjs/http'\n",
                action(`GET ${path}`, `index(${request(parents, false)})`, 'json({ data: [] })'),
                action(`POST ${path}`, `store(${request(parents, false)})`, 'created({ data: {} })'),
                action(`GET ${member}`, `show(${request(own, true)})`, `json({ data: { id: request.param('${parameter}') } })`),
                action(`PUT ${member}`, `update(${request(own, true)})`, `json({ data: { id: request.param('${parameter}') } })`),
                action(`DELETE ${member}`, `destroy(${request(own, false)})`, 'noContent()'),
            ].join('\n')
        case 'resource':
            return [
                "import { type HttpRequest, view } from 'mimarjs/http'\nimport { redirectRoute } from 'mimarjs/routing'\nimport { html } from 'mimarjs/view'\n",
                action(`GET ${path}`, `index(${request(parents, false)})`, heading(title)),
                action(`GET ${path}/create`, `create(${request(parents, false)})`, heading(`New ${singular}`)),
                action(`POST ${path}`, `store(${request(parents, parents.length > 0)})`, redirectTo('index', parents)),
                action(
                    `GET ${member}`,
                    `show(${request(own, true)})`,
                    heading(`${singular.charAt(0).toUpperCase()}${singular.slice(1)} \${request.param('${parameter}')}`),
                ),
                action(`GET ${member}/edit`, `edit(${request(own, true)})`, heading(`Edit ${singular} \${request.param('${parameter}')}`)),
                action(`PUT ${member}`, `update(${request(own, true)})`, redirectTo('show', own)),
                action(`DELETE ${member}`, `destroy(${request(own, parents.length > 0)})`, redirectTo('index', parents)),
            ].join('\n')
    }
}
