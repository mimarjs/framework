// The plain-text part of a message, derived from its HTML when the mailable gives none: links become `text (url)`,
// headings are underlined, list items start with "- ", data tables become one line per row with cells joined by " | ",
// and what a reader cannot see (the head, styles, scripts, the preheader) is left out.

const entities: Readonly<Record<string, string>> = Object.freeze({
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
    nbsp: ' ',
    copy: '©',
    reg: '®',
    hellip: '…',
    mdash: '—',
    ndash: '–',
})

function decode(text: string): string {
    return text.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (match, entity: string) => {
        if (entity.startsWith('#x') || entity.startsWith('#X')) return String.fromCodePoint(Number.parseInt(entity.slice(2), 16))
        if (entity.startsWith('#')) return String.fromCodePoint(Number.parseInt(entity.slice(1), 10))
        return entities[entity.toLowerCase()] ?? match
    })
}

function attribute(attributes: string, name: string): string | null {
    const match = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(attributes)
    if (match === null) return null
    return decode(match[1] ?? match[2] ?? match[3] ?? '')
}

/** Elements whose content a reader never sees. */
const hidden: readonly string[] = Object.freeze(['head', 'style', 'script', 'title', 'template'])
/** Elements that start and end a block of text. */
const blocks: readonly string[] = Object.freeze(['p', 'div', 'table', 'thead', 'tbody', 'ul', 'ol', 'blockquote', 'pre', 'center'])
const voids: readonly string[] = Object.freeze(['br', 'hr', 'img', 'meta', 'link', 'input', 'col', 'source', 'wbr'])

interface Open {
    readonly tag: string
    /** Where its text starts in the output, for links and headings. */
    readonly start: number
    readonly href: string | null
    /** A data table (cells on one line) rather than a layout table. */
    readonly data: boolean
}

/** The plain-text version of a message's HTML. */
export function htmlToText(markup: string): string {
    let output = ''
    const open: Open[] = []
    let skipping: { tag: string; depth: number } | null = null
    /** Whether the next cell of the current row is its first. */
    let firstCell = true

    const newline = (count = 1) => {
        output = output.replace(/[ \t]+$/, '')
        const existing = /\n*$/.exec(output)?.[0].length ?? 0
        if (output.length === 0) return
        if (existing < count) output += '\n'.repeat(count - existing)
    }
    const inDataTable = () => {
        for (let index = open.length - 1; index >= 0; index--) if (open[index]!.tag === 'table') return open[index]!.data
        return false
    }

    const tokens = /<!--[\s\S]*?-->|<!doctype[^>]*>|<(\/?)([a-zA-Z][a-zA-Z0-9-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>|([^<]+)|</gi
    for (const match of markup.matchAll(tokens)) {
        const [whole, slash, rawTag, attributes = '', text] = match
        const tag = rawTag?.toLowerCase()
        if (skipping !== null) {
            if (tag === skipping.tag) skipping.depth += slash === '/' ? -1 : voids.includes(tag) ? 0 : 1
            if (skipping.depth === 0) skipping = null
            continue
        }
        if (tag === undefined) {
            // Text, a comment, the doctype, or a "<" that starts no tag (kept as text).
            if (text === undefined && whole !== '<') continue
            const words = decode(text ?? whole).replace(/\s+/g, ' ')
            if (words.trim() === '') {
                if (!/\s$/.test(output) && output !== '' && words !== '') output += ' '
                continue
            }
            output += /[\s]$/.test(output) || output === '' ? words.replace(/^ /, '') : words
            continue
        }
        if (slash !== '/') {
            if (hidden.includes(tag) || /(?:^|\s)data-mimar-preheader\b/i.test(attributes)) {
                if (!voids.includes(tag) && !/\/\s*$/.test(attributes)) skipping = { tag, depth: 1 }
                continue
            }
            if (tag === 'br') {
                newline()
                continue
            }
            if (tag === 'hr') {
                newline(2)
                output += '---'
                newline(2)
                continue
            }
            if (/^h[1-6]$/.test(tag) || tag === 'p' || tag === 'blockquote' || tag === 'ul' || tag === 'ol') newline(2)
            else if (blocks.includes(tag)) newline()
            if (tag === 'li') {
                newline()
                output += '- '
            }
            if (tag === 'tr') {
                newline()
                firstCell = true
            }
            if (tag === 'td' || tag === 'th') {
                if (inDataTable()) {
                    if (!firstCell) output = `${output.replace(/[ \t]+$/, '')} | `
                } else newline()
                firstCell = false
            }
            if (voids.includes(tag)) continue
            open.push({
                tag,
                start: output.length,
                href: tag === 'a' ? attribute(attributes, 'href') : null,
                data: tag === 'table' && /(?:^|\s)data-mimar-table\b/i.test(attributes),
            })
            continue
        }
        // A closing tag: close up to the matching open element.
        let index = open.length - 1
        while (index >= 0 && open[index]!.tag !== tag) index--
        if (index < 0) continue
        const element = open[index]!
        open.length = index
        const inner = output.slice(element.start).trim()
        if (tag === 'a' && element.href !== null && element.href !== '' && !element.href.startsWith('#')) {
            const href = element.href.replace(/^mailto:/i, '')
            if (inner === '') output += href
            else if (inner !== href) output = `${output.replace(/\s+$/, '')} (${href})`
        } else if (/^h[1-6]$/.test(tag) && inner !== '') {
            output = `${output.slice(0, element.start)}${inner}\n${(tag === 'h1' ? '=' : '-').repeat([...inner].length)}`
            newline(2)
        } else if (tag === 'p' || tag === 'blockquote' || tag === 'ul' || tag === 'ol' || tag === 'table') newline(2)
        else if (blocks.includes(tag) || tag === 'li' || tag === 'tr') newline()
    }
    return output
        .split('\n')
        .map((line) => line.replace(/[ \t]+$/, '').replace(/^[ \t]+/, ''))
        .join('\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim()
}
