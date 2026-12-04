// Type-checks the code samples in the guides.
//
// The guides live in the docs repository. Every fenced `ts` block in its Markdown files is written to a file inside
// the docs fixture application (packages/mimar/tests/fixtures/docs-app), where `mimar/*` resolves to the framework's
// source and `app/*` to the fixture's own files (the fixture names itself `app`, as applications do), and the lot is
// checked with tsc. A block that is deliberately partial carries the marker `<!-- snippet -->` on the line before its
// opening fence and is skipped.
//
// The docs checkout is found through MIMAR_DOCS_PATH, else ../docs or ../mimarjs/docs. Without one, the check is skipped
// with a note; with MIMAR_DOCS_PATH set (as in CI), a missing checkout is an error.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { docsCheckout, report, repositoryRoot, walk } from './lib.ts'

export interface Sample {
    file: string
    line: number
    code: string
}

export function extractSamples(markdown: string, file: string): Sample[] {
    const lines = markdown.split('\n')
    const samples: Sample[] = []
    for (let index = 0; index < lines.length; index++) {
        const fence = /^(\s*)(`{3,})ts\s*$/.exec(lines[index]!)
        if (!fence) continue
        let previous = index - 1
        while (previous >= 0 && lines[previous]!.trim() === '') previous--
        const skip = previous >= 0 && lines[previous]!.trim() === '<!-- snippet -->'
        const start = index + 1
        let end = start
        while (end < lines.length && lines[end]!.trim() !== fence[2]) end++
        if (!skip) samples.push({ file, line: start + 1, code: lines.slice(start, end).join('\n') })
        index = end
    }
    return samples
}

export interface CheckDocsOptions {
    root: string
    docs: string
    fixture: string
}

const header = 2 // lines written above each sample

export function checkDocs({ root, docs, fixture }: CheckDocsOptions): { samples: number; problems: string[] } {
    const samples = existsSync(docs)
        ? walk(docs, (name) => name.endsWith('.md')).flatMap((file) => extractSamples(readFileSync(join(docs, file), 'utf8'), file))
        : []
    if (samples.length === 0) return { samples: 0, problems: [] }

    const output = join(fixture, '.docs-check')
    rmSync(output, { recursive: true, force: true })
    mkdirSync(output, { recursive: true })
    const source = join(root, 'packages', 'mimar', 'src')
    const generated = new Map<string, Sample>()
    samples.forEach((sample, index) => {
        const name = `sample-${String(index + 1).padStart(3, '0')}.ts`
        generated.set(name, sample)
        writeFileSync(join(output, name), `// ${sample.file}:${sample.line}\nexport {}\n${sample.code}\n`)
    })
    writeFileSync(
        join(output, 'tsconfig.json'),
        JSON.stringify(
            {
                extends: join(root, 'tsconfig.base.json'),
                compilerOptions: {
                    noEmit: true,
                    typeRoots: [join(root, 'node_modules', '@types')],
                    noUnusedLocals: false,
                    paths: { mimar: [join(source, 'index.ts')], 'mimar/*': [join(source, '*', 'index.ts')] },
                },
                include: ['*.ts', join(fixture, 'app'), join(fixture, 'database'), join(fixture, 'routes')],
            },
            null,
            4,
        ),
    )

    const problems: string[] = []
    try {
        execFileSync(
            process.execPath,
            [join(root, 'node_modules', 'typescript', 'bin', 'tsc'), '-p', join(output, 'tsconfig.json'), '--pretty', 'false'],
            {
                encoding: 'utf8',
                stdio: 'pipe',
            },
        )
    } catch (error) {
        const text = `${(error as { stdout?: string }).stdout ?? ''}${(error as { stderr?: string }).stderr ?? ''}`
        for (const line of text.split('\n').filter(Boolean)) {
            const match = /([\w.-]+\.ts)\((\d+),(\d+)\): (.*)$/.exec(line)
            const sample = match ? generated.get(match[1]!) : undefined
            if (match && sample) {
                problems.push(`docs/${sample.file}:${sample.line + Number(match[2]) - header - 1}:${match[3]} ${match[4]}`)
            } else {
                problems.push(line.replace(`${relative(root, output)}/`, ''))
            }
        }
    }
    return { samples: samples.length, problems }
}

if (import.meta.main) {
    const root = repositoryRoot()
    const docs = docsCheckout(root)
    if (docs === null || !existsSync(docs)) {
        if (process.env.MIMAR_DOCS_PATH) {
            report('check-docs', [`MIMAR_DOCS_PATH is ${process.env.MIMAR_DOCS_PATH}, but there is no docs checkout there.`], '')
        } else {
            console.log('check-docs: skipped, no docs checkout found (set MIMAR_DOCS_PATH, or clone mimarjs/docs next to this repository)')
        }
    } else {
        const result = checkDocs({ root, docs, fixture: join(root, 'packages', 'mimar', 'tests', 'fixtures', 'docs-app') })
        report(
            'check-docs',
            result.problems,
            `${result.samples} documentation sample${result.samples === 1 ? '' : 's'} in ${docs} type-check`,
        )
    }
}
