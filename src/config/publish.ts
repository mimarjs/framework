// The file `mimar config:publish` writes into config/: a change to one framework section that changes nothing as
// written. It lists the section's settings, the variables they are read from and their defaults, and shows one change,
// commented out. The defaults stay the framework's, so a later version's defaults still reach the application.
import { type SectionDescription, sectionDefaults } from './settings.ts'

/** The widest a comment line gets, its `// ` included, unless one word is longer. */
const width = 118

/** Text wrapped into comment lines of at most `width` characters. */
function wrap(text: string, indent = ''): string[] {
    const prefix = `${indent}// `
    const lines: string[] = []
    let line = ''
    for (const word of text.split(' ')) {
        if (line !== '' && prefix.length + line.length + 1 + word.length > width) {
            lines.push(`${prefix}${line}`)
            line = word
        } else line = line === '' ? word : `${line} ${word}`
    }
    if (line !== '') lines.push(`${prefix}${line}`)
    return lines
}

/** Words split into lines of at most `size` characters, for a table's last column. */
function lines(text: string, size: number): string[] {
    const result: string[] = []
    let line = ''
    for (const word of text.split(' ')) {
        if (line !== '' && line.length + 1 + word.length > size) {
            result.push(line)
            line = word
        } else line = line === '' ? word : `${line} ${word}`
    }
    result.push(line)
    return result
}

/** The settings as an aligned table in comment lines: a variable per line, and long defaults wrapped. */
function settingsTable(section: SectionDescription): string[] {
    const rows = sectionDefaults(section)
    const keyWidth = Math.max('Setting'.length, ...rows.map((row) => row.key.length))
    const variableWidth = Math.max('Variable'.length, ...rows.flatMap((row) => row.variables.map((variable) => variable.length)))
    const defaultWidth = Math.max(30, width - '// '.length - keyWidth - variableWidth - 4)
    const render = (cells: readonly string[]) =>
        `// ${cells[0]!.padEnd(keyWidth)}  ${cells[1]!.padEnd(variableWidth)}  ${cells[2]!}`.trimEnd()
    const table = [render(['Setting', 'Variable', 'Default']), render(['-'.repeat(keyWidth), '-'.repeat(variableWidth), '-'.repeat(7)])]
    for (const row of rows) {
        const variables = row.variables.length > 0 ? row.variables : ['—']
        const defaults = lines(row.default, defaultWidth)
        for (let index = 0; index < Math.max(variables.length, defaults.length); index++) {
            table.push(render([index === 0 ? row.key : '', variables[index] ?? '', defaults[index] ?? '']))
        }
    }
    return table
}

/**
 * The application's own `services` section, which config/services.ts has held since the first starter: the settings of
 * other services, read with `config(services)`.
 */
const ownServices = [
    "// The application's own settings for other services, read from the environment once at startup. Read them with",
    '// config(services).',
    'export const services = defineConfig((_env) => ({',
    "    // stripe: { key: env.required('STRIPE_KEY') },",
    '}))',
]

/** The text of `config/<section>.ts`. */
export function publishedConfig(section: SectionDescription): string {
    const { name, guide, example } = section
    return [
        "import { defineConfig } from 'mimarjs'",
        '',
        ...wrap(
            `${section.summary} Each setting is read from the variable beside it. When the variable is not set, the ` +
                "framework's default applies, so a new default in a later Mimar reaches this application too. This file " +
                'changes nothing until you edit the function below: set a value there in code, or add what no variable ' +
                'can express.',
        ),
        '//',
        ...wrap(`\`npx mimar config:show ${name}\` prints the values in use, and \`npx mimar docs ${guide}\` is the guide.`),
        '//',
        ...settingsTable(section),
        `export default defineConfig('${name}', (${name}, env) => {`,
        ...wrap(example.comment, '    '),
        ...example.code.map((line) => `    // ${line}`),
        '})',
        ...(name === 'services' ? ['', ...ownServices] : []),
        '',
    ].join('\n')
}
