// Type-check scaling: how long `tsc --noEmit` takes on an application of a given size.
//
// The generator writes a synthetic application with N models (each with four relationships, two of them circular
// across files), a handler file per model (an index page with eager loading and a count, a show page, a store action
// with a validated input), a page-props type per model, and one routes file linking every handler. Until the model,
// routing and validation modules exist, the type machinery comes from the API design spikes, which are kept with the
// maintainer's plan outside this repository: pass their folder with --spikes (default: ../../reference/spikes from
// the repository root's point of view, that is `reference/spikes` in the repository root).
//
//   node benchmarks/typecheck/run.ts [--spikes <dir>] [--sizes 20,100,300]
//
// Results are written to benchmarks/typecheck.json.
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { cpus, totalmem } from 'node:os'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'

const root = join(import.meta.dirname, '..', '..')
const flag = (name: string) => {
    const index = process.argv.indexOf(name)
    return index === -1 ? undefined : process.argv[index + 1]
}
const spikes = flag('--spikes') ?? join(root, 'reference', 'spikes')
const sizes = (flag('--sizes') ?? '20,100,300').split(',').map(Number)
const output = join(import.meta.dirname, 'generated')
const tsc = join(root, 'node_modules', 'typescript', 'bin', 'tsc')

if (!existsSync(join(spikes, '01-models.ts'))) {
    console.error(`typecheck: the API spikes were not found in ${spikes}. Pass their folder with --spikes <dir>.`)
    process.exit(1)
}

/** The library part of a spike: everything above the marker that starts its example application. */
function library(file: string, marker: string, exports: string[], replacements: [string, string][] = []): string {
    let text = readFileSync(join(spikes, file), 'utf8')
    const end = text.indexOf(marker)
    if (end === -1) throw new Error(`${file}: marker "${marker}" not found`)
    text = text.slice(0, end)
    for (const [from, to] of replacements) {
        if (!text.includes(from)) throw new Error(`${file}: "${from}" not found`)
        text = text.replace(from, to)
    }
    return `// Generated from the API spike ${file}. Do not edit.\n${text}\nexport { ${exports.join(', ')} }\n`
}

function generate(size: number, directory: string): number {
    rmSync(directory, { recursive: true, force: true })
    for (const folder of ['lib', 'models', 'handlers', 'pages']) mkdirSync(join(directory, folder), { recursive: true })

    writeFileSync(
        join(directory, 'lib', 'models.ts'),
        library(
            '01-models.ts',
            '// ───────────────────────── application models',
            ['Model', 'column', 'belongsTo', 'hasMany', 'belongsToMany', 'type Loaded'],
            [["type ForeignKeyOf<I> = I extends Post ? 'postId' : I extends User ? 'userId' : never", 'type ForeignKeyOf<I> = never']],
        ),
    )
    writeFileSync(
        join(directory, 'lib', 'routes.ts'),
        library('02-routes-and-pages.ts', '// ───────────────────────── application code', [
            'inertia',
            'route',
            'redirectRoute',
            'type HttpRequest',
            'type Router',
            'type PageProps',
        ]),
    )
    writeFileSync(
        join(directory, 'lib', 'validation.ts'),
        library('03-validation.ts', '// ───────────────────────── application code', [
            'input',
            'v',
            'authenticated',
            'type AuthorizedInput',
        ]),
    )
    writeFileSync(
        join(directory, 'lib', 'validate.ts'),
        "import type { AuthorizedInput } from './validation.ts'\nexport declare function validate<T>(input: AuthorizedInput<T>): Promise<T>\n",
    )

    const name = (index: number) => `M${((index % size) + size) % size}`
    let files = 4
    for (let index = 0; index < size; index++) {
        const parent = name(index + 1)
        const owner = name(index + 7)
        const child = name(index + 3)
        const tag = name(index + 11)
        const imports = [...new Set([parent, owner, child, tag].filter((model) => model !== name(index)))]
        writeFileSync(
            join(directory, 'models', `m${index}.ts`),
            `import { Model, column, belongsTo, hasMany, belongsToMany } from '../lib/models.ts'
${imports.map((model) => `import { ${model} } from './${model.toLowerCase()}.ts'`).join('\n')}

export class ${name(index)} extends Model('table_${index}', {
    id: column.id(),
    name: column.string(),
    title: column.string(),
    body: column.text().nullable(),
    votes: column.integer().default(),
    status: column.enum(['draft', 'published', 'archived']).default(),
    meta: column.json<{ canonical?: string; tags: string[] }>().nullable(),
    publishedAt: column.timestamp().nullable(),
    parentId: column.bigint(),
    ownerId: column.bigint().nullable(),
    ...column.timestamps(),
}) {
    override relations() {
        return {
            parent: belongsTo(() => ${parent}),
            owner: belongsTo(() => ${owner}),
            children: hasMany(() => ${child}),
            tags: belongsToMany(() => ${tag}),
        }
    }

    isPublished(): boolean {
        return this.publishedAt !== null
    }
}
`,
        )
        writeFileSync(
            join(directory, 'handlers', `h${index}.ts`),
            `import { inertia, redirectRoute, type HttpRequest } from '../lib/routes.ts'
import { authenticated, input, v } from '../lib/validation.ts'
import { validate } from '../lib/validate.ts'
import { ${name(index)} } from '../models/m${index}.ts'

const Store = input({
    name: v.string().required().max(255),
    title: v.string().required().max(255),
    body: v.string().max(10_000),
    votes: v.number().integer().min(0),
    status: v.enum(['draft', 'published', 'archived']).required(),
    tags: v.array(v.string().required()),
}).authorize(authenticated)

export async function index(_request: HttpRequest) {
    const rows = await ${name(index)}.query().where('status', 'published').with('owner', 'parent.owner').withCount('children').latest().limit(20).get()
    return inertia.render('M${index}/Index', { rows, total: rows.length })
}

export async function show(request: HttpRequest<{ id: string }>) {
    const row = await ${name(index)}.query().where('id', Number(request.params.id)).with('children', 'tags').firstOrFail()
    const loaded = await row.load('parent')
    return inertia.render('M${index}/Show', { row, parentName: loaded.parent.name, children: row.children })
}

export async function store(_request: HttpRequest) {
    const form = await validate(Store)
    const row = await ${name(index)}.create({ name: form.name, title: form.title, body: form.body, votes: form.votes ?? 0, status: form.status, parentId: 1, ownerId: null, meta: { tags: form.tags ?? [] }, publishedAt: null })
    await row.update({ votes: (form.votes ?? 0) + 1 })
    return redirectRoute(show, { id: row.id })
}
`,
        )
        writeFileSync(
            join(directory, 'pages', `p${index}.ts`),
            `import type { PageProps } from '../lib/routes.ts'
import type * as handlers from '../handlers/h${index}.ts'

export function show(props: PageProps<typeof handlers.show>): string {
    return [props.row.title, props.parentName, props.children.map((child) => child.name).join(', '), props.row.tags.length].join(' ')
}

export function index(props: PageProps<typeof handlers.index>): number {
    return props.rows.reduce((sum, row) => sum + row.childrenCount + row.owner?.votes!, props.total)
}
`,
        )
        files += 3
    }
    writeFileSync(
        join(directory, 'routes.ts'),
        `import { route, type Router } from './lib/routes.ts'
${Array.from({ length: size }, (_, index) => `import * as h${index} from './handlers/h${index}.ts'`).join('\n')}

export default (router: Router) => {
${Array.from(
    { length: size },
    (_, index) => `    router.get('/m${index}', h${index}.index)
    router.get('/m${index}/{id}', h${index}.show)
    router.post('/m${index}', h${index}.store)`,
).join('\n')}
}

export const links = [${Array.from({ length: size }, (_, index) => `route(h${index}.show, { id: ${index} })`).join(', ')}]
`,
    )
    files += 1
    writeFileSync(
        join(directory, 'tsconfig.json'),
        JSON.stringify(
            {
                extends: join(root, 'tsconfig.base.json'),
                compilerOptions: {
                    noEmit: true,
                    typeRoots: [join(root, 'node_modules', '@types')],
                    tsBuildInfoFile: join(directory, '.tsbuildinfo'),
                },
                include: ['**/*.ts'],
            },
            null,
            4,
        ),
    )
    return files
}

interface Measurement {
    seconds: number
    memoryMegabytes: number | null
    instantiations: number | null
    types: number | null
}

function measure(directory: string, extra: string[] = []): Measurement {
    const started = performance.now()
    const result = spawnSync(process.execPath, [tsc, '-p', join(directory, 'tsconfig.json'), '--extendedDiagnostics', ...extra], {
        encoding: 'utf8',
    })
    const seconds = (performance.now() - started) / 1000
    const text = `${result.stdout}${result.stderr}`
    if (result.status !== 0) throw new Error(`tsc failed on ${directory}:\n${text.split('\n').slice(0, 30).join('\n')}`)
    const number = (label: RegExp) => {
        const match = label.exec(text)
        return match ? Number(match[1]!.replace(/[^\d.]/g, '')) : null
    }
    return {
        seconds: Math.round(seconds * 100) / 100,
        memoryMegabytes: (() => {
            const kilobytes = number(/Memory used:\s*([\d,]+)K/)
            return kilobytes === null ? null : Math.round(kilobytes / 1024)
        })(),
        instantiations: number(/Instantiations:\s*([\d,]+)/),
        types: number(/Types:\s*([\d,]+)/),
    }
}

const results = []
for (const size of sizes) {
    const directory = join(output, `models-${size}`)
    const files = generate(size, directory)
    measure(directory) // warm the file system cache
    const runs = [measure(directory), measure(directory), measure(directory)]
    const full = runs.sort((a, b) => a.seconds - b.seconds)[1]!

    // The recheck an editor or `tsc --incremental` does after one handler file changes.
    measure(directory, ['--incremental'])
    writeFileSync(
        join(directory, 'handlers', 'h0.ts'),
        `${readFileSync(join(directory, 'handlers', 'h0.ts'), 'utf8')}\nexport const touched = 1\n`,
    )
    const recheck = measure(directory, ['--incremental'])

    results.push({
        models: size,
        files,
        handlers: size * 3,
        routes: size * 3,
        inputs: size,
        pages: size * 2,
        full,
        oneFileChanged: recheck,
    })
    console.log(
        `typecheck: ${size} models (${files} files): ${full.seconds} s, ${full.memoryMegabytes} MB, ${full.instantiations?.toLocaleString('en')} instantiations; one file changed: ${recheck.seconds} s`,
    )
}

const report = {
    measured: new Date().toISOString().slice(0, 10),
    node: process.version,
    typescript: execFileSync(process.execPath, [tsc, '--version'], { encoding: 'utf8' }).trim(),
    machine: `${cpus()[0]?.model ?? 'unknown CPU'}, ${cpus().length} cores, ${Math.round(totalmem() / 1024 ** 3)} GB, ${process.platform}/${process.arch}`,
    source: 'API design spikes 01 (models), 02 (routes and pages), 03 (validation)',
    method: 'Median of three full `tsc --noEmit --extendedDiagnostics` runs after one warm-up; then an `--incremental` run after one handler file changed.',
    budget: { models: 100, seconds: 15 },
    results,
}
writeFileSync(join(root, 'benchmarks', 'typecheck.json'), `${JSON.stringify(report, null, 4)}\n`)
