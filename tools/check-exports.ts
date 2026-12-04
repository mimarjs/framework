// Keeps the `exports` map of packages/mimar equal to the public modules listed in tools/layers.json:
// every public subpath has an index.ts and an entry, and nothing else is reachable.
import { existsSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { readJson, readLayers, report, repositoryRoot } from './lib.ts'

type Target = string | Record<string, string>

export function checkExports(root: string): string[] {
    const config = readLayers(root)
    const packageDirectory = join(root, 'packages', 'mimar')
    const src = join(packageDirectory, 'src')
    const manifest = readJson<{ exports?: Record<string, Target> }>(join(packageDirectory, 'package.json'))
    const exportsMap = manifest.exports ?? {}
    const problems: string[] = []

    const expected = new Map<string, string>([['.', '']])
    for (const [name, module] of Object.entries(config.modules)) {
        if (module.subpath) expected.set(module.subpath, `${name}/`)
        for (const [subpath, folder] of Object.entries(module.nested ?? {})) expected.set(subpath, `${name}/${folder}/`)
    }

    for (const [subpath, target] of Object.entries(exportsMap)) {
        if (subpath.includes('*') || JSON.stringify(target).includes('*')) {
            problems.push(`exports["${subpath}"]: wildcards are not allowed; every public subpath is listed.`)
            continue
        }
        if (subpath === './package.json') continue
        const directory = expected.get(subpath)
        if (directory === undefined) {
            problems.push(
                `exports["${subpath}"] is not a public module. Give the module a "subpath" in tools/layers.json, or remove the entry.`,
            )
            continue
        }
        const wanted = {
            'mimar-source': `./src/${directory}index.ts`,
            types: `./dist/${directory}index.d.ts`,
            default: `./dist/${directory}index.js`,
        }
        if (typeof target !== 'object' || JSON.stringify(target) !== JSON.stringify(wanted)) {
            problems.push(`exports["${subpath}"] must be ${JSON.stringify(wanted)} (in that order).`)
        }
    }

    for (const [subpath, directory] of expected) {
        if (!(subpath in exportsMap)) problems.push(`The public subpath "${subpath}" has no entry in the exports map of packages/mimar.`)
        if (!existsSync(join(src, directory, 'index.ts'))) problems.push(`The public subpath "${subpath}" has no src/${directory}index.ts.`)
    }

    for (const entry of readdirSync(src)) {
        if (!statSync(join(src, entry)).isDirectory()) continue
        if (!(entry in config.modules)) {
            problems.push(`src/${entry}/ is not a module listed in tools/layers.json.`)
        } else if (!existsSync(join(src, entry, 'index.ts'))) {
            problems.push(`src/${entry}/ has no index.ts. Every module has one; it is the module's whole surface.`)
        }
    }
    for (const name of Object.keys(config.modules)) {
        if (!existsSync(join(src, name))) problems.push(`tools/layers.json lists \`${name}\`, but src/${name}/ does not exist.`)
    }
    return problems
}

if (import.meta.main) {
    report('check-exports', checkExports(repositoryRoot()), 'the exports map matches the public modules')
}
