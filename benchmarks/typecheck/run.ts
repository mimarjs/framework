// Type-check scaling: how long `tsc --noEmit` takes on an application of a given size.
//
// The generator writes a synthetic application with N models (each with four relationships, two of them circular
// across files), a handler file per model (an index page with eager loading and a count, a show page, a store action
// with a validated input), a page-props type per model, and one routes file linking every handler. It imports the
// framework as an application does, from its built type declarations: run `pnpm build` first.
//
//   node benchmarks/typecheck/run.ts [--sizes 20,100,300]     measure, and record the results in benchmarks/typecheck.json
//   node benchmarks/typecheck/run.ts --check                  measure the recorded sizes again and compare (CI)
//
// The check fails when a size needs more than the tolerance in budgets.json beyond the recorded instantiations or
// types, which tsc counts the same on every machine; and beyond the recorded seconds, on the machine that recorded them.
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
const checking = process.argv.includes('--check')
const recordFile = join(root, 'benchmarks', 'typecheck.json')
const output = join(import.meta.dirname, 'generated')
const tsc = join(root, 'node_modules', 'typescript', 'bin', 'tsc')
const machineName = `${cpus()[0]?.model ?? 'unknown CPU'}, ${cpus().length} cores, ${Math.round(totalmem() / 1024 ** 3)} GB, ${process.platform}/${process.arch}`

if (!existsSync(join(root, 'dist', 'index.d.ts'))) {
    console.error('typecheck: the generated application imports the built package. Run pnpm build first.')
    process.exit(1)
}

function generate(size: number, directory: string): number {
    rmSync(directory, { recursive: true, force: true })
    for (const folder of ['models', 'handlers', 'pages']) mkdirSync(join(directory, folder), { recursive: true })

    const name = (index: number) => `M${((index % size) + size) % size}`
    let files = 0
    for (let index = 0; index < size; index++) {
        const parent = name(index + 1)
        const owner = name(index + 7)
        const child = name(index + 3)
        const tag = name(index + 11)
        const imports = [...new Set([parent, owner, child, tag].filter((model) => model !== name(index)))]
        writeFileSync(
            join(directory, 'models', `m${index}.ts`),
            `import { belongsTo, belongsToMany, column, hasMany, Model } from 'mimarjs/model'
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
    parentId: column.foreignId(),
    ownerId: column.foreignId().nullable(),
    ...column.timestamps(),
}) {
    override relations() {
        return {
            parent: belongsTo(() => ${parent}),
            owner: belongsTo(() => ${owner}),
            children: hasMany(() => ${child}, { foreignKey: 'parentId' }),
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
            `import type { HttpRequest } from 'mimarjs/http'
import { inertia } from 'mimarjs/inertia'
import { redirectRoute } from 'mimarjs/routing'
import { authenticated, input, v } from 'mimarjs/validation'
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
    const row = await ${name(index)}.query().where('id', request.paramInt('id')).with('children', 'tags').firstOrFail()
    const loaded = await row.load('parent')
    return inertia.render('M${index}/Show', { row, parentName: loaded.parent.name, children: row.children })
}

export async function store(request: HttpRequest) {
    const form = await request.validate(Store)
    const row = await ${name(index)}.create({ name: form.name, title: form.title, body: form.body ?? null, votes: form.votes ?? 0, status: form.status, parentId: 1, ownerId: null, meta: { tags: form.tags ?? [] }, publishedAt: null })
    await row.update({ votes: (form.votes ?? 0) + 1 })
    return redirectRoute(show, { id: row.id })
}
`,
        )
        writeFileSync(
            join(directory, 'pages', `p${index}.ts`),
            `import type { PageProps } from 'mimarjs/client'
import type * as handlers from '../handlers/h${index}.ts'

export function show(props: PageProps<typeof handlers.show>): string {
    return [props.row.title, props.parentName, props.children.map((child) => child.name).join(', '), props.row.tags.length].join(' ')
}

export function index(props: PageProps<typeof handlers.index>): number {
    return props.rows.reduce((sum, row) => sum + row.childrenCount + (row.owner?.votes ?? 0), props.total)
}
`,
        )
        files += 3
    }
    writeFileSync(
        join(directory, 'routes.ts'),
        `import { route, type Router } from 'mimarjs/routing'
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
                    // The built declarations, as an application sees the package.
                    customConditions: [],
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

interface Recorded {
    machine: string
    results: { models: number; full: Measurement }[]
}

function measureSize(size: number) {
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
    rmSync(directory, { recursive: true, force: true })
    console.log(
        `typecheck: ${size} models (${files} files): ${full.seconds} s, ${full.memoryMegabytes} MB, ${full.instantiations?.toLocaleString('en')} instantiations; one file changed: ${recheck.seconds} s`,
    )
    return { models: size, files, handlers: size * 3, routes: size * 3, inputs: size, pages: size * 2, full, oneFileChanged: recheck }
}

if (checking) {
    const recorded = JSON.parse(readFileSync(recordFile, 'utf8')) as Recorded
    const budgets = JSON.parse(readFileSync(join(root, 'benchmarks', 'budgets.json'), 'utf8')) as {
        typeCheck: { tolerancePercent: number }
    }
    const allowed = 1 + budgets.typeCheck.tolerancePercent / 100
    const sameMachine = recorded.machine === machineName
    let failed = false
    for (const before of recorded.results) {
        const now = measureSize(before.models).full
        const over = (label: string, current: number | null, previous: number | null) => {
            if (current === null || previous === null || current <= previous * allowed) return
            console.error(
                `typecheck: ${before.models} models need ${current.toLocaleString('en')} ${label}, more than ${budgets.typeCheck.tolerancePercent}% over the ${previous.toLocaleString('en')} recorded.`,
            )
            failed = true
        }
        over('instantiations', now.instantiations, before.full.instantiations)
        over('types', now.types, before.full.types)
        if (sameMachine) over('seconds', now.seconds, before.full.seconds)
    }
    if (failed) {
        console.error(
            'typecheck: if the types need it, record the new figures (node benchmarks/typecheck/run.ts) with the reason in budgets.json.',
        )
        process.exitCode = 1
    } else {
        console.log(
            `typecheck: within ${budgets.typeCheck.tolerancePercent}% of the recorded instantiations and types${sameMachine ? ' and seconds' : ' (seconds are compared on the recording machine only)'}.`,
        )
    }
} else {
    const sizes = (flag('--sizes') ?? '20,100,300').split(',').map(Number)
    const results = sizes.map(measureSize)
    const report = {
        measured: new Date().toISOString().slice(0, 10),
        node: process.version,
        typescript: execFileSync(process.execPath, [tsc, '--version'], { encoding: 'utf8' }).trim(),
        machine: machineName,
        source: 'the built package (dist/*.d.ts): mimarjs/model, mimarjs/routing, mimarjs/validation, mimarjs/inertia, mimarjs/client',
        method: 'Median of three full `tsc --noEmit --extendedDiagnostics` runs after one warm-up; then an `--incremental` run after one handler file changed.',
        results,
    }
    writeFileSync(recordFile, `${JSON.stringify(report, null, 4)}\n`)
}
