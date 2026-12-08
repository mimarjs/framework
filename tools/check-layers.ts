// Enforces the module layering of src/, as declared in tools/layers.json.
//
//   1. A module imports only from a lower layer, or from its own layer when tools/layers.json lists the pair.
//   2. Another module is imported only through its index.ts.
//   3. The forbidden pairs in layers.json are never imported, whatever their layers.
//   4. Nothing imports `foundation` except the modules listed in foundationImporters (and the root index).
//   5. Layer 0 imports Node built-ins only; other bare imports must be dependencies of the package.
//   6. A module's index.ts contains only `export ... from` statements.
//   7. No module-level mutable state (`let`, `var`, or a module-level Map/Set) outside the allowed files.
//   8. `Date.now()` and `new Date()` only in src/time; `process.env` only in src/env.
//   9. No tests in src/: they live in tests/<module>/, so src/ holds only what the package ships.
//  10. A browser-safe module (browserSafe) imports other modules and packages with `import type` only, so its built
//      code loads nothing from the server.
//  11. A module's internal provider (src/<module>/provider.ts) uses only the public Registrar, as a package's provider
//      does: it imports `foundation` with `import type` only, registers no internal binding (`{ internal: true }`) and
//      never reaches the Application.
import { readFileSync } from 'node:fs'
import { dirname, join, normalize, relative, sep } from 'node:path'
import { type LayerConfig, readJson, readLayers, report, repositoryRoot, walk } from './lib.ts'

interface Import {
    specifier: string
    line: number
}

const importPatterns = [
    /\bfrom\s*['"]([^'"]+)['"]/g, // import … from '…', export … from '…'
    /^\s*import\s*['"]([^'"]+)['"]/gm, // import '…'
    /\bimport\(\s*['"]([^'"]+)['"]\s*\)/g, // import('…')
]

/**
 * Marks which characters of `source` are code: not inside a comment, a string, a regular expression or the text of a
 * template literal. Template text such as a generator's stub holds `import … from '…'` lines that are not imports.
 */
function codePositions(source: string): Uint8Array {
    const code = new Uint8Array(source.length)
    const templates: number[] = [] // the brace depth at each open `${`
    let depth = 0
    let last = '' // the last code character that is not a space, to tell a regular expression from a division
    let index = 0
    const templateText = () => {
        while (index < source.length) {
            if (source[index] === '\\') index += 2
            else if (source[index] === '`') {
                index++
                return
            } else if (source[index] === '$' && source[index + 1] === '{') {
                templates.push(++depth)
                index += 2
                return
            } else index++
        }
    }
    while (index < source.length) {
        const character = source[index]!
        const next = source[index + 1]
        if (character === '/' && next === '/') {
            while (index < source.length && source[index] !== '\n') index++
        } else if (character === '/' && next === '*') {
            const end = source.indexOf('*/', index + 2)
            index = end < 0 ? source.length : end + 2
        } else if (character === "'" || character === '"') {
            index++
            while (index < source.length && source[index] !== character && source[index] !== '\n') index += source[index] === '\\' ? 2 : 1
            index++
            last = character
        } else if (character === '/' && (last === '' || '(,=:[!&|?{};+-*%<>~^'.includes(last))) {
            let inClass = false
            index++
            while (index < source.length && source[index] !== '\n' && (inClass || source[index] !== '/')) {
                if (source[index] === '\\') index++
                else if (source[index] === '[') inClass = true
                else if (source[index] === ']') inClass = false
                index++
            }
            index++
            last = '/'
        } else if (character === '`') {
            index++
            templateText()
            last = '`'
        } else if (character === '}' && templates.at(-1) === depth) {
            templates.pop()
            depth--
            index++
            templateText()
            last = '`'
        } else {
            if (character === '{') depth++
            if (character === '}') depth--
            code[index] = 1
            if (!/\s/.test(character)) last = character
            index++
        }
    }
    return code
}

export function findImports(source: string): Import[] {
    const code = codePositions(source)
    const found: Import[] = []
    for (const pattern of importPatterns) {
        for (const match of source.matchAll(pattern)) {
            const keyword = match.index + match[0].search(/from|import/)
            if (code[keyword] !== 1) continue
            const specifier = match[1]!
            const line = source.slice(0, match.index).split('\n').length
            found.push({ specifier, line })
        }
    }
    return found.sort((a, b) => a.line - b.line)
}

/**
 * The imports of a browser-safe file that load code at run time: anything but `import type` and `export type` from
 * outside its own module. `import { type X }` counts, since the module is still loaded for it.
 */
function valueImports(source: string, file: string, src: string, own: string): Import[] {
    const found: Import[] = []
    const code = codePositions(source)
    const statements =
        /\bimport\s+(type\s+)?(?:[\w$*\s{},]+?\s*from\s*)?['"]([^'"]+)['"]|\bexport\s+(type\s+)?(?:\*(?:\s+as\s+[\w$]+)?|\{[^}]*\})\s*from\s*['"]([^'"]+)['"]|\bimport\(\s*['"]([^'"]+)['"]\s*\)/g
    for (const match of source.matchAll(statements)) {
        if (code[match.index] !== 1) continue
        if (match[1] !== undefined || match[3] !== undefined) continue // import type, export type
        const specifier = match[2] ?? match[4] ?? match[5]!
        if (specifier.startsWith('.')) {
            const target = relative(src, normalize(join(dirname(join(src, file)), specifier)))
                .split(sep)
                .join('/')
            if (moduleOf(target) === own) continue
        }
        found.push({ specifier, line: source.slice(0, match.index).split('\n').length })
    }
    return found
}

/** Strips comments and string contents well enough to look at the statements of a file. */
function withoutComments(source: string): string {
    return source.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ' ')).replace(/(^|[^:])\/\/.*$/gm, '$1')
}

function moduleOf(file: string): string | null {
    const parts = file.split('/')
    return parts.length > 1 ? parts[0]! : null
}

export function checkLayers(root: string): string[] {
    const config: LayerConfig = readLayers(root)
    const src = join(root, 'src')
    const manifest = readJson<{ dependencies?: Record<string, string>; peerDependencies?: Record<string, string> }>(
        join(root, 'package.json'),
    )
    const declared = new Set([...Object.keys(manifest.dependencies ?? {}), ...Object.keys(manifest.peerDependencies ?? {})])
    const problems: string[] = []
    const layerName = (layer: number) => `${layer} ${config.layers[layer] ?? ''}`.trim()

    for (const file of walk(src, (name) => name.endsWith('.ts'))) {
        const source = readFileSync(join(src, file), 'utf8')
        const own = moduleOf(file)
        const ownConfig = own ? config.modules[own] : undefined
        const where = `src/${file}`

        if (own && !ownConfig) {
            problems.push(`${where}: module \`${own}\` is not listed in tools/layers.json. Add it with its layer.`)
            continue
        }

        const nestedIndex = own !== null && Object.values(ownConfig?.nested ?? {}).some((folder) => file === `${own}/${folder}/index.ts`)
        if (file.endsWith('/index.ts') && (file.split('/').length === 2 || nestedIndex)) {
            const statements = withoutComments(source)
                .split(/;|\n(?=\s*export\b)/)
                .map((statement) => statement.trim())
                .filter(Boolean)
            for (const statement of statements) {
                if (!/^export\s*(type\s*)?(\*|\{[\s\S]*?\})\s*(from\s*['"][^'"]+['"])?$/.test(statement) && statement !== 'export {}') {
                    problems.push(`${where}: an index.ts holds only re-exports. Move \`${statement.split('\n')[0]}\` into its own file.`)
                }
            }
        }

        if (/\.test(-d)?\.ts$/.test(file)) {
            problems.push(`${where}: tests live in tests/, not src/. Move it to tests/${file}; src/ holds only what the package ships.`)
            continue
        }

        if (!config.mutableStateAllowed.includes(file)) {
            const code = withoutComments(source).split('\n')
            code.forEach((text, index) => {
                const declaration = /^(?:export\s+)?(let|var)\s/.exec(text)
                if (declaration) {
                    problems.push(
                        `${where}:${index + 1}: module-level \`${declaration[1]}\`. State lives on the Application or in the scope, never at module level.`,
                    )
                } else if (/^(export\s+)?const\s+\w+\s*(:[^=]+)?=\s*new\s+(Map|Set|WeakMap|WeakSet)\b/.test(text)) {
                    problems.push(
                        `${where}:${index + 1}: a module-level Map or Set is mutable state. Keep it on the Application or in the scope.`,
                    )
                }
            })
        }

        withoutComments(source)
            .split('\n')
            .forEach((text, index) => {
                if (own !== 'time' && /\bDate\.now\(|\bnew Date\(/.test(text)) {
                    problems.push(`${where}:${index + 1}: read the time with now() (or Temporal), not Date. Only src/time touches Date.`)
                }
                if (own !== 'env' && /\bprocess\.env\b/.test(text)) {
                    problems.push(`${where}:${index + 1}: only src/env reads process.env. Read configuration through config() or an Env.`)
                }
            })

        const internalProvider = own !== null && own !== 'foundation' && file === `${own}/provider.ts`
        if (internalProvider) {
            for (const { specifier, line } of valueImports(source, file, src, own)) {
                const target = specifier.startsWith('.')
                    ? moduleOf(
                          relative(src, normalize(join(dirname(join(src, file)), specifier)))
                              .split(sep)
                              .join('/'),
                      )
                    : null
                if (target === 'foundation') {
                    problems.push(
                        `${where}:${line}: an internal provider imports \`foundation\` with \`import type\` only. It registers through the Registrar its register() is given, as a package's provider does.`,
                    )
                }
            }
            withoutComments(source)
                .split('\n')
                .forEach((text, index) => {
                    if (/\binternal\s*:\s*true\b/.test(text)) {
                        problems.push(
                            `${where}:${index + 1}: an internal provider uses only the public Registrar, which has no \`{ internal: true }\` binding. Bind with app.singleton(), app.bind() or app.instance().`,
                        )
                    }
                    if (/\bApplication\b/.test(text)) {
                        problems.push(
                            `${where}:${index + 1}: an internal provider never reaches the Application. Use what the Registrar (register) and Services (boot) give it.`,
                        )
                    }
                })
        }

        if (own !== null && config.browserSafe.includes(own)) {
            for (const { specifier, line } of valueImports(source, file, src, own)) {
                problems.push(
                    `${where}:${line}: \`${own}\` runs in the browser, so it imports \`${specifier}\` with \`import type\` only. Move the code it needs into the module.`,
                )
            }
        }

        for (const { specifier, line } of findImports(source)) {
            const at = `${where}:${line}`
            if (specifier.startsWith('node:')) continue

            if (!specifier.startsWith('.')) {
                const name = specifier.startsWith('@') ? specifier.split('/').slice(0, 2).join('/') : specifier.split('/')[0]!
                if (name === 'mimarjs') {
                    problems.push(`${at}: framework code imports other modules by relative path, not through \`${specifier}\`.`)
                } else if (ownConfig?.layer === 0) {
                    problems.push(`${at}: layer 0 (support) imports Node built-ins only, not \`${specifier}\`.`)
                } else if (!declared.has(name)) {
                    problems.push(`${at}: \`${name}\` is not a dependency of the framework. Dependencies are a closed list.`)
                }
                continue
            }

            const target = normalize(join(dirname(join(src, file)), specifier))
            const inSrc = relative(src, target).split(sep).join('/')
            if (inSrc.startsWith('..')) {
                problems.push(`${at}: \`${specifier}\` leaves src/.`)
                continue
            }
            const targetModule = moduleOf(inSrc)
            if (targetModule === own) continue
            if (targetModule === null) {
                problems.push(`${at}: nothing imports the package's root index; import the module that defines the value.`)
                continue
            }
            const targetConfig = config.modules[targetModule]
            if (!targetConfig) {
                problems.push(`${at}: \`${targetModule}\` is not a module listed in tools/layers.json.`)
                continue
            }
            if (inSrc !== `${targetModule}/index.ts`) {
                problems.push(`${at}: import \`${targetModule}\` through its index.ts, not \`${inSrc}\`. Export what you need from it.`)
            }
            if (own === null) continue // the root index may re-export any module

            const forbidden = config.forbidden.find((pair) => pair.from === own && pair.to === targetModule)
            if (forbidden) {
                problems.push(`${at}: \`${own}\` must not import \`${targetModule}\`: ${forbidden.why}.`)
                continue
            }
            // An internal provider's type imports of foundation (Registrar, Services) are checked by rule 11.
            if (targetModule === 'foundation' && internalProvider) continue
            if (targetModule === 'foundation' && !config.foundationImporters.includes(own)) {
                problems.push(`${at}: nothing imports \`foundation\` except ${config.foundationImporters.join(', ')} and the CLI entry.`)
                continue
            }
            const ownLayer = ownConfig!.layer
            if (targetConfig.layer > ownLayer) {
                problems.push(
                    `${at}: \`${own}\` (layer ${layerName(ownLayer)}) must not import \`${targetModule}\` (layer ${layerName(targetConfig.layer)}). A module imports only from lower layers.`,
                )
            } else if (targetConfig.layer === ownLayer && !config.sameLayer.some((pair) => pair.from === own && pair.to === targetModule)) {
                problems.push(
                    `${at}: \`${own}\` imports \`${targetModule}\` from the same layer (${layerName(ownLayer)}). List the pair under sameLayer in tools/layers.json with the reason.`,
                )
            }
        }
    }
    return problems
}

if (import.meta.main) {
    report('check-layers', checkLayers(repositoryRoot()), 'the module layering holds')
}
