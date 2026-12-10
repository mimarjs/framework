// Type-checks the code samples in the guides.
//
// The guides live in the docs repository. Every fenced `ts` and `tsx` block in its Markdown files is written to a file
// inside the docs fixture application (tests/fixtures/docs-app), where `app/*` resolves to the fixture's own files (the
// fixture names itself `app`, as applications do), and the lot is checked with tsc, in two projects as an application
// has them: server code as Node runs it, with `mimarjs/*` resolving to the framework's source; browser code (a tsx
// sample, or one that uses the Inertia or Echo client or import.meta.glob) as Vite bundles it, with the DOM's types and
// `mimarjs/*` resolving to the declarations the package ships (api/). Every `json` block must parse. No sample is skipped.
//
// A sample that shows part of a file gets the rest from a setup comment right before its fence, which readers do not
// see (GitHub and the site hide HTML comments, and the package's copy of the guides leaves them out):
//
//     <!-- setup
//     import type { Router } from 'mimarjs/routing'
//     import * as posts from 'app/http/handlers/posts'
//     declare const route: Router
//     -->
//     ```ts
//     route.get('/posts', posts.index)
//     ```
//
// The setup's code goes above the sample. A line `/* sample */` in it puts the sample there instead, for a sample that
// sits inside something: a method of an object, a statement in a function, an element in JSX.
//
// The docs checkout is found through MIMAR_DOCS_PATH, else ../docs or ../mimarjs/docs. Without one, the check is skipped
// with a note; with MIMAR_DOCS_PATH set (as in CI), a missing checkout is an error. Guide names on the command line
// (`node tools/check-docs.ts routing.md`) check those guides only.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { docsCheckout, report, repositoryRoot, walk } from './lib.ts'

/** A line of a sample's file as tsc sees it, with where it is in the guide. */
export interface SampleLine {
    text: string
    /** The line in the guide, from 1. */
    line: number
    /** Whether it comes from the setup comment, which readers do not see. */
    hidden: boolean
}

export interface Sample {
    file: string
    /** The guide line of the sample's first line of code. */
    line: number
    language: 'ts' | 'tsx'
    /** What the guide shows. */
    code: string
    /** The file that is checked: the setup's lines and the sample's. */
    lines: SampleLine[]
}

export interface Extracted {
    samples: Sample[]
    /** The number of `json` blocks, which parsed or are in `problems`. */
    json: number
    problems: string[]
}

const setupStart = '<!-- setup'
const setupEnd = '-->'
const samplePlace = '/* sample */'

/** The samples in one guide, and what is wrong with its blocks: an unclosed fence, a json block that does not parse, a skipped sample. */
export function extractSamples(markdown: string, file: string): Extracted {
    const lines = markdown.replace(/\r\n/g, '\n').split('\n')
    const samples: Sample[] = []
    const problems: string[] = []
    let json = 0
    let setup: { line: number; lines: SampleLine[] } | null = null

    for (let index = 0; index < lines.length; index++) {
        const text = lines[index]!
        const trimmed = text.trim()
        if (trimmed === '<!-- snippet -->') {
            problems.push(`${file}:${index + 1} skips the sample after it, and every sample is checked: give it a setup comment instead.`)
            continue
        }
        if (trimmed === setupStart) {
            const start = index + 1
            const body: SampleLine[] = []
            index++
            while (index < lines.length && lines[index]!.trim() !== setupEnd) {
                body.push({ text: lines[index]!, line: index + 1, hidden: true })
                index++
            }
            if (index >= lines.length) {
                problems.push(`${file}:${start} opens a setup comment that no "${setupEnd}" line closes.`)
                break
            }
            if (setup) problems.push(`${file}:${setup.line} has a setup comment that no code block follows.`)
            setup = { line: start, lines: body }
            continue
        }

        const fence = /^\s*(`{3,}|~{3,})([\w-]*)\s*$/.exec(text)
        if (!fence) {
            if (trimmed !== '' && setup) {
                problems.push(`${file}:${setup.line} has a setup comment, but a ts or tsx block does not follow it.`)
                setup = null
            }
            continue
        }
        const marker = fence[1]!
        const language = fence[2]!
        let end = index + 1
        while (end < lines.length && lines[end]!.trim() !== marker) end++
        if (end >= lines.length) {
            problems.push(`${file}:${index + 1} opens a code block that is never closed.`)
            break
        }
        const body = lines.slice(index + 1, end)
        if (language === 'ts' || language === 'tsx') {
            const code = body.map((line, offset) => ({ text: line, line: index + 2 + offset, hidden: false }))
            let checked = code
            if (setup) {
                const place = setup.lines.findIndex((line) => line.text.trim() === samplePlace)
                checked =
                    place === -1 ? [...setup.lines, ...code] : [...setup.lines.slice(0, place), ...code, ...setup.lines.slice(place + 1)]
            }
            samples.push({ file, line: index + 2, language, code: body.join('\n'), lines: checked })
        } else {
            if (setup)
                problems.push(`${file}:${setup.line} has a setup comment before a ${language || 'plain'} block; setup is for ts and tsx.`)
            if (language === 'json') {
                json++
                try {
                    JSON.parse(body.join('\n'))
                } catch (error) {
                    problems.push(`${file}:${index + 2} has a json block that does not parse: ${(error as Error).message}`)
                }
            }
        }
        setup = null
        index = end
    }
    if (setup) problems.push(`${file}:${setup.line} has a setup comment that no code block follows.`)
    return { samples, json, problems }
}

export interface CheckDocsOptions {
    root: string
    docs: string
    fixture: string
    /** Check these guides only (paths relative to the docs checkout). */
    only?: readonly string[]
}

export interface CheckDocsResult {
    samples: number
    json: number
    problems: string[]
}

const header = 2 // lines written above each sample

/**
 * Whether a sample is code for the browser, which Vite bundles: a component (tsx), or code that uses the Inertia or Echo
 * client or Vite's import.meta.glob.
 */
export function isBrowserCode(code: string, language: string): boolean {
    return language === 'tsx' || /from '(@inertiajs\/|laravel-echo|@laravel\/echo-)|import\.meta\.glob/.test(code)
}

export function checkDocs({ root, docs, fixture, only }: CheckDocsOptions): CheckDocsResult {
    const files = existsSync(docs) ? walk(docs, (name) => name.endsWith('.md')).filter((file) => !only || only.includes(file)) : []
    const extracted = files.map((file) => extractSamples(readFileSync(join(docs, file), 'utf8'), file))
    const samples = extracted.flatMap((guide) => guide.samples)
    const json = extracted.reduce((sum, guide) => sum + guide.json, 0)
    const problems = extracted.flatMap((guide) => guide.problems.map((problem) => `docs/${problem}`))
    if (samples.length === 0) return { samples: 0, json, problems }

    // A partial run gets a folder of its own, so that it can run beside another.
    const output = join(fixture, only ? `.docs-check-${process.pid}` : '.docs-check')
    rmSync(output, { recursive: true, force: true })
    const source = join(root, 'src')
    const generated = new Map<string, Sample>()
    const vite = join(root, 'node_modules', 'vite', 'client.d.ts')
    // Server code is checked as Node runs it, against the framework's source. Browser code (pages, the client entries) is
    // checked as Vite bundles it, against the declarations the package ships (the API snapshot), the way an application's
    // resources/js/tsconfig.json does: the server source does not type-check with the browser's DOM types.
    const projects = [
        {
            folder: output,
            browser: false,
            compilerOptions: { paths: { mimarjs: [join(source, 'index.ts')], 'mimarjs/*': [join(source, '*', 'index.ts')] } },
            include: [join(fixture, 'app'), join(fixture, 'bootstrap'), join(fixture, 'database'), join(fixture, 'routes'), vite],
        },
        {
            folder: join(output, 'browser'),
            browser: true,
            compilerOptions: {
                module: 'esnext',
                moduleResolution: 'bundler',
                lib: ['es2024', 'esnext.temporal', 'dom', 'dom.iterable'],
                paths: { mimarjs: [join(root, 'api', 'index.d.ts')], 'mimarjs/*': [join(root, 'api', '*', 'index.d.ts')] },
            },
            // As in an application: bootstrap/app.ts for what Register says, and the fixture's declarations for packages the
            // framework does not install. The rest comes in by import.
            include: [join(fixture, 'bootstrap', 'app.ts'), join(fixture, 'app', 'ambient'), vite],
        },
    ]
    for (const project of projects) mkdirSync(project.folder, { recursive: true })
    samples.forEach((sample, index) => {
        const name = `sample-${String(index + 1).padStart(3, '0')}.${sample.language}`
        generated.set(name, sample)
        const text = sample.lines.map((line) => line.text).join('\n')
        const folder = projects.find((project) => project.browser === isBrowserCode(text, sample.language))!.folder
        writeFileSync(join(folder, name), `// ${sample.file}:${sample.line}\nexport {}\n${text}\n`)
    })

    for (const project of projects) {
        writeFileSync(
            join(project.folder, 'tsconfig.json'),
            JSON.stringify(
                {
                    extends: join(root, 'tsconfig.base.json'),
                    compilerOptions: {
                        noEmit: true,
                        jsx: 'react-jsx',
                        typeRoots: [join(root, 'node_modules', '@types')],
                        noUnusedLocals: false,
                        ...project.compilerOptions,
                    },
                    include: ['*.ts', '*.tsx', ...project.include],
                },
                null,
                4,
            ),
        )
        try {
            execFileSync(
                process.execPath,
                [join(root, 'node_modules', 'typescript', 'bin', 'tsc'), '-p', join(project.folder, 'tsconfig.json'), '--pretty', 'false'],
                { encoding: 'utf8', stdio: 'pipe' },
            )
        } catch (error) {
            const text = `${(error as { stdout?: string }).stdout ?? ''}${(error as { stderr?: string }).stderr ?? ''}`
            for (const line of text.split('\n').filter(Boolean)) {
                const match = /([\w.-]+\.tsx?)\((\d+),(\d+)\): (.*)$/.exec(line)
                const sample = match ? generated.get(match[1]!) : undefined
                if (match && sample) {
                    const at = sample.lines[Number(match[2]) - header - 1]
                    const where = at ? `${at.line}:${match[3]}${at.hidden ? ' (in its setup)' : ''}` : `${sample.line}`
                    problems.push(`docs/${sample.file}:${where} ${match[4]}`)
                } else {
                    problems.push(line.replace(`${relative(root, project.folder)}/`, ''))
                }
            }
        }
    }
    if (only) rmSync(output, { recursive: true, force: true })
    return { samples: samples.length, json, problems }
}

if (import.meta.main) {
    const root = repositoryRoot()
    const docs = docsCheckout(root)
    const only = process.argv.slice(2).filter((argument) => argument.endsWith('.md'))
    if (docs === null || !existsSync(docs)) {
        if (process.env.MIMAR_DOCS_PATH) {
            report('check-docs', [`MIMAR_DOCS_PATH is ${process.env.MIMAR_DOCS_PATH}, but there is no docs checkout there.`], '')
        } else {
            console.log('check-docs: skipped, no docs checkout found (set MIMAR_DOCS_PATH, or clone mimarjs/docs next to this repository)')
        }
    } else {
        const result = checkDocs({
            root,
            docs,
            fixture: join(root, 'tests', 'fixtures', 'docs-app'),
            ...(only.length > 0 ? { only } : {}),
        })
        const samples = `${result.samples} documentation sample${result.samples === 1 ? '' : 's'}`
        const json = `${result.json} json block${result.json === 1 ? '' : 's'}`
        report('check-docs', result.problems, `${samples} in ${docs} type-check, and ${json} parse`)
    }
}
