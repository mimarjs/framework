// Reading SQLite's own statements. SQLite keeps each table, index and trigger as the text that created it (with later
// ALTER TABLE changes applied), so rebuilding a table means taking that text apart: its column definitions, its table
// constraints, and the names they mention.

/** The index just past the quoted text that starts at `start` (a doubled quote is part of the text). */
function skipQuoted(text: string, start: number, quote: string): number {
    let index = start + 1
    while (index < text.length) {
        if (text[index] === quote) {
            if (text[index + 1] === quote) {
                index += 2
                continue
            }
            return index + 1
        }
        index++
    }
    return text.length
}

/** The index past a quoted name, a string or a comment starting at `index`, or `index` itself when none starts there. */
function skip(text: string, index: number): number {
    const character = text[index]
    if (character === "'" || character === '"' || character === '`') return skipQuoted(text, index, character)
    if (character === '[') {
        const end = text.indexOf(']', index + 1)
        return end === -1 ? text.length : end + 1
    }
    if (character === '-' && text[index + 1] === '-') {
        const end = text.indexOf('\n', index)
        return end === -1 ? text.length : end + 1
    }
    if (character === '/' && text[index + 1] === '*') {
        const end = text.indexOf('*/', index + 2)
        return end === -1 ? text.length : end + 2
    }
    return index
}

/** Splits `text` at `separator` where it is outside quotes, comments and parentheses. Blank parts are dropped. */
export function splitTopLevel(text: string, separator: ',' | ';'): string[] {
    const parts: string[] = []
    let depth = 0
    let start = 0
    let index = 0
    while (index < text.length) {
        const next = skip(text, index)
        if (next !== index) {
            index = next
            continue
        }
        const character = text[index]
        if (character === '(') depth++
        else if (character === ')') depth--
        else if (character === separator && depth === 0) {
            parts.push(text.slice(start, index))
            start = index + 1
        }
        index++
    }
    parts.push(text.slice(start))
    return parts.map((part) => part.trim()).filter((part) => part !== '')
}

/** The text without its comments, for telling a statement from a comment. */
export function withoutComments(text: string): string {
    let result = ''
    let index = 0
    while (index < text.length) {
        const next = skip(text, index)
        if (next === index) {
            result += text[index]
            index++
        } else {
            const character = text[index]
            if (character === "'" || character === '"' || character === '`' || character === '[') result += text.slice(index, next)
            index = next
        }
    }
    return result.trim()
}

/** The index of the first `(` outside quotes, and of the `)` that closes it. */
function parentheses(text: string): readonly [number, number] {
    let depth = 0
    let open = -1
    let index = 0
    while (index < text.length) {
        const next = skip(text, index)
        if (next !== index) {
            index = next
            continue
        }
        if (text[index] === '(') {
            if (depth === 0 && open === -1) open = index
            depth++
        } else if (text[index] === ')') {
            depth--
            if (depth === 0 && open !== -1) return [open, index]
        }
        index++
    }
    return [open, -1]
}

/** A `create table` statement's column definitions and table constraints, and the options after them (`strict`). */
export function parseCreateTable(text: string): { readonly definitions: readonly string[]; readonly tail: string } {
    const [open, close] = parentheses(text)
    if (open === -1 || close === -1) throw new Error(`Cannot read the table definition: ${text}`)
    return { definitions: splitTopLevel(text.slice(open + 1, close), ','), tail: text.slice(close + 1).trimEnd() }
}

/** An identifier written quoted (`"a ""b"""`, `` `a` ``, `[a]`) or bare, without its quotes. */
function unquote(token: string): string {
    const first = token[0]
    if (first === '"' || first === '`') return token.slice(1, -1).replaceAll(`${first}${first}`, first)
    if (first === '[') return token.slice(1, -1)
    return token
}

const identifierToken = /^\s*("(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]|[^\s(,]+)/

/** The name a column definition starts with. */
export function leadingName(definition: string): string {
    return unquote(identifierToken.exec(definition)?.[1] ?? definition)
}

/** A table constraint (`primary key (…)`, `constraint … foreign key …`), not a column. */
export function isConstraint(definition: string): boolean {
    return /^\s*(constraint|primary|unique|check|foreign)\b/i.test(definition)
}

/** The name of a `constraint "name" …` definition, or null. */
export function constraintName(definition: string): string | null {
    const match = /^\s*constraint\s+("(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]|\S+)/i.exec(definition)
    return match === null ? null : unquote(match[1]!)
}

/** Whether a definition is the table's primary key constraint. */
export function isPrimaryConstraint(definition: string): boolean {
    return /^\s*(constraint\s+("(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]|\S+)\s+)?primary\s+key\b/i.test(definition)
}

/** Every name a fragment mentions, quoted or bare, in lower case. String literals are not names. */
export function namesIn(text: string): Set<string> {
    const names = new Set<string>()
    let index = 0
    while (index < text.length) {
        const character = text[index]!
        const next = skip(text, index)
        if (next !== index) {
            if (character === '"' || character === '`' || character === '[') names.add(unquote(text.slice(index, next)).toLowerCase())
            index = next
            continue
        }
        const word = /^[A-Za-z_][A-Za-z0-9_$]*/.exec(text.slice(index))
        if (word !== null) {
            names.add(word[0].toLowerCase())
            index += word[0].length
        } else index++
    }
    return names
}

/** The part of a `create index` statement after the table name: its columns, and a `where` clause if any. */
export function indexedPart(text: string): string {
    const [open] = parentheses(text)
    return open === -1 ? '' : text.slice(open)
}

/** A `create index` statement with another index name. */
export function renameIndexStatement(text: string, quoted: string): string {
    return text.replace(
        /^(\s*create\s+(?:unique\s+)?index\s+(?:if\s+not\s+exists\s+)?)("(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]|[^\s(]+)/i,
        (_match, head: string) => `${head}${quoted}`,
    )
}
