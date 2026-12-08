// Fuzz tests for the `html` tag: templates assembled from static fragments with gaps in many places, filled with hostile
// values. Whatever comes in, `html` either refuses with UnsafeInterpolationError or writes markup in which the values
// add no element, give no event handler or srcdoc its value, and leave no URL with an unsafe scheme. The output is read
// by a tokenizer written from the HTML standard (SVG and MathML content left out), and compared with the same template
// rendered with every value null.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { html, UnsafeInterpolationError } from '../../src/view/html.ts'
import { ascii, forAll, hostile, type Random } from '../fixtures/fuzz.ts'

interface Tag {
    readonly end: boolean
    readonly name: string
    /** The first attribute of each name, with character references read. */
    readonly attributes: ReadonlyMap<string, string>
}

const space = /[\t\n\f\r ]/
const alpha = /[a-zA-Z]/
const lower = (text: string) => text.replace(/[A-Z]/g, (letter) => letter.toLowerCase())

const named = new Map([
    ['amp', '&'],
    ['lt', '<'],
    ['gt', '>'],
    ['quot', '"'],
    ['apos', "'"],
    ['nbsp', '\u00a0'],
    ['Tab', '\t'],
    ['NewLine', '\n'],
    ['colon', ':'],
    ['plus', '+'],
    ['period', '.'],
    ['fjlig', 'fj'],
])
/** References that may go without their `;`. In an attribute, not when a letter, digit or `=` follows. */
const legacy = ['amp', 'lt', 'gt', 'quot', 'nbsp']

/** An attribute value with its character references read. */
function decode(value: string): string {
    return value.replace(/&#(\d+);?|&#x([\da-f]+);?|&([a-zA-Z][a-zA-Z\d]*)(;?)/gi, (whole, decimal, hex, name, semicolon, at) => {
        if (name !== undefined) {
            if (semicolon === ';') return named.get(name) ?? whole
            const after = value[at + whole.length]
            return legacy.includes(name) && (after === undefined || !/[=a-zA-Z\d]/.test(after)) ? named.get(name)! : whole
        }
        const code = decimal === undefined ? Number.parseInt(hex, 16) : Number.parseInt(decimal, 10)
        if (code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return '\ufffd'
        return String.fromCodePoint(code)
    })
}

/** Reads a tag from `index` (just after `<` or `</`). Returns the tag, or null at the end of the input, and where reading stopped. */
function readTag(input: string, index: number, end: boolean): [Tag | null, number] {
    let name = ''
    while (index < input.length && !space.test(input[index]!) && input[index] !== '/' && input[index] !== '>')
        name += lower(input[index++]!)
    const attributes = new Map<string, string>()
    let current: { name: string; value: string } | null = null
    let quote = ''
    const finish = () => {
        if (current !== null && !attributes.has(current.name)) attributes.set(current.name, decode(current.value))
        current = null
    }
    let state: 'before' | 'name' | 'afterName' | 'beforeValue' | 'quoted' | 'unquoted' | 'afterQuoted' | 'selfClosing' = 'before'
    for (; index < input.length; index++) {
        const character = input[index]!
        switch (state) {
            case 'before':
                if (space.test(character)) break
                if (character === '/') state = 'selfClosing'
                else if (character === '>') return [{ end, name, attributes }, index + 1]
                else {
                    current = { name: lower(character), value: '' }
                    state = 'name'
                }
                break
            case 'name':
                if (space.test(character)) state = 'afterName'
                else if (character === '/') {
                    finish()
                    state = 'selfClosing'
                } else if (character === '>') {
                    finish()
                    return [{ end, name, attributes }, index + 1]
                } else if (character === '=') state = 'beforeValue'
                else current!.name += lower(character)
                break
            case 'afterName':
                if (space.test(character)) break
                finish()
                if (character === '/') state = 'selfClosing'
                else if (character === '=') {
                    // the attribute just finished takes the value: undo the finish
                    const last = [...attributes.keys()].at(-1)!
                    current = { name: last, value: '' }
                    attributes.delete(last)
                    state = 'beforeValue'
                } else if (character === '>') return [{ end, name, attributes }, index + 1]
                else {
                    current = { name: lower(character), value: '' }
                    state = 'name'
                }
                break
            case 'beforeValue':
                if (space.test(character)) break
                if (character === '"' || character === "'") {
                    quote = character
                    state = 'quoted'
                } else if (character === '>') {
                    finish()
                    return [{ end, name, attributes }, index + 1]
                } else {
                    current!.value += character
                    state = 'unquoted'
                }
                break
            case 'quoted':
                if (character === quote) {
                    finish()
                    state = 'afterQuoted'
                } else current!.value += character
                break
            case 'unquoted':
                if (space.test(character)) {
                    finish()
                    state = 'before'
                } else if (character === '>') {
                    finish()
                    return [{ end, name, attributes }, index + 1]
                } else current!.value += character
                break
            case 'afterQuoted':
                if (space.test(character)) state = 'before'
                else if (character === '/') state = 'selfClosing'
                else if (character === '>') return [{ end, name, attributes }, index + 1]
                else {
                    state = 'before'
                    index--
                }
                break
            case 'selfClosing':
                if (character === '>') return [{ end, name, attributes }, index + 1]
                state = 'before'
                index--
                break
        }
    }
    return [null, input.length]
}

/** Whether `input` has `tag` (such as `</title`) at `index`, followed by white space, `/` or `>`. */
function tagAt(input: string, index: number, tag: string): boolean {
    if (input.slice(index, index + tag.length).toLowerCase() !== tag) return false
    const next = input[index + tag.length]
    return next !== undefined && (space.test(next) || next === '/' || next === '>')
}

/** Where a <script> element's content ends (at its `</script`), following the script data states; -1 if it never does. */
function scriptEnd(input: string, index: number): number {
    let state: 'data' | 'escaped' | 'double' = 'data'
    let dashes = 0
    while (index < input.length) {
        const character = input[index]!
        if (state === 'data') {
            if (input.startsWith('<!--', index)) {
                state = 'escaped'
                dashes = 2
                index += 4
                continue
            }
            if (tagAt(input, index, '</script')) return index
            index++
            continue
        }
        if (character === '-') {
            dashes = Math.min(dashes + 1, 2)
            index++
            continue
        }
        if (character === '>') {
            if (dashes === 2) state = 'data'
            dashes = 0
            index++
            continue
        }
        dashes = 0
        if (character === '<' && state === 'escaped') {
            if (tagAt(input, index, '</script')) return index
            if (tagAt(input, index, '<script')) {
                state = 'double'
                index += 8
                continue
            }
        } else if (character === '<' && state === 'double' && tagAt(input, index, '</script')) {
            state = 'escaped'
            index += 9
            continue
        }
        index++
    }
    return -1
}

const rcdata = ['title', 'textarea']
const rawtext = ['style', 'xmp', 'iframe', 'noembed', 'noframes', 'noscript']

/**
 * The start and end tags of an HTML document (not inside SVG or MathML), and the text of its scripts, as a browser with
 * scripting on reads them.
 */
function tokenize(input: string): { tags: Tag[]; scripts: string[] } {
    const tags: Tag[] = []
    const scripts: string[] = []
    let index = 0
    /** After a start tag of these, the content is text up to the element's end tag. */
    let raw = ''
    while (index < input.length) {
        if (raw === 'plaintext') break
        if (raw === 'script') {
            const end = scriptEnd(input, index)
            scripts.push(input.slice(index, end === -1 ? undefined : end))
            if (end === -1) break
            index = end
            raw = ''
        } else if (raw !== '') {
            let end = index
            while (end < input.length && !(input[end] === '<' && tagAt(input, end, `</${raw}`))) end++
            if (end >= input.length) break
            index = end
            raw = ''
        }
        const open = input.indexOf('<', index)
        if (open === -1) break
        const next = input[open + 1]
        const toClose = () => {
            const close = input.indexOf('>', open + 2)
            return close === -1 ? input.length : close + 1
        }
        if (next === '!') {
            if (input.startsWith('--', open + 2)) {
                const after = open + 4
                const abrupt = /^-?>/.exec(input.slice(after))
                if (abrupt !== null) index = after + abrupt[0].length
                else {
                    const ends = [input.indexOf('-->', after), input.indexOf('--!>', after)].filter((at) => at !== -1)
                    if (ends.length === 0) break
                    const at = Math.min(...ends)
                    index = at + (input.startsWith('-->', at) ? 3 : 4)
                }
            } else index = toClose()
        } else if (next === '?') index = toClose()
        else if (next === '/') {
            const after = input[open + 2]
            if (after === undefined) break
            if (after === '>') index = open + 3
            else if (alpha.test(after)) {
                const [tag, stop] = readTag(input, open + 2, true)
                if (tag !== null) tags.push(tag)
                index = stop
            } else index = toClose()
        } else if (next !== undefined && alpha.test(next)) {
            const [tag, stop] = readTag(input, open + 1, false)
            if (tag !== null) {
                tags.push(tag)
                if (tag.name === 'script' || tag.name === 'plaintext' || rcdata.includes(tag.name) || rawtext.includes(tag.name))
                    raw = tag.name
            }
            index = stop
        } else index = open + 1
    }
    return { tags, scripts }
}

const urlAttributes = [
    'href',
    'src',
    'action',
    'formaction',
    'xlink:href',
    'poster',
    'cite',
    'background',
    'data',
    'manifest',
    'longdesc',
    'icon',
]

/** Whether a browser would follow `url` to a scheme other than http, https, mailto, tel or cid. */
function unsafe(url: string): boolean {
    // The URL parser removes leading and trailing C0 controls and spaces, and tabs and newlines anywhere.
    let read = url
    while (read !== '' && read.charCodeAt(0) <= 0x20) read = read.slice(1)
    while (read !== '' && read.charCodeAt(read.length - 1) <= 0x20) read = read.slice(0, -1)
    read = read.replace(/[\t\n\r]/g, '')
    // what html writes in place of an unsafe URL: a browser goes nowhere
    if (read === 'about:invalid#unsafe') return false
    const scheme = /^([a-zA-Z][a-zA-Z\d+.-]*):/.exec(read)
    return scheme !== null && !['http', 'https', 'mailto', 'tel', 'cid'].includes(scheme[1]!.toLowerCase())
}

/** The URL of a refresh (`5; url=/next`), as the standard reads it; null if there is none. */
function refreshUrl(content: string): string | null {
    let at = 0
    const skip = () => {
        while (at < content.length && space.test(content[at]!)) at++
    }
    skip()
    const start = at
    while (at < content.length && /\d/.test(content[at]!)) at++
    if (at === start && content[at] !== '.') return null
    while (at < content.length && /[\d.]/.test(content[at]!)) at++
    if (at < content.length) {
        if (!/[;,\t\n\f\r ]/.test(content[at]!)) return null
        skip()
        if (content[at] === ';' || content[at] === ',') at++
        skip()
    }
    if (at >= content.length) return null
    let url = content.slice(at)
    const prefix = /^url[\t\n\f\r ]*=[\t\n\f\r ]*/i.exec(url)
    if (prefix === null && /^u/i.test(url)) return url
    if (prefix !== null) url = url.slice(prefix[0].length)
    const quote = url[0]
    if (quote === '"' || quote === "'") {
        const end = url.indexOf(quote, 1)
        url = url.slice(1, end === -1 ? undefined : end)
    }
    return url
}

const gap = Symbol('gap')
type Piece = string | typeof gap

/** Static fragments: tags, attributes and their quotes, raw-text elements, comments, references and URL pieces. */
const fragments: readonly string[] = [
    ...['text', ' ', '\n', '<p>', '</p>', '<b>', '</b>', '<br/>', '<div ', '<a ', '<img ', '<form ', '<button ', '<iframe ', '<meta '],
    ...['>', '/>', '/', '<', '</', '<!', '<!-', '<?', '&', '&amp;', '&#106;', '&#x6A', '&colon;', '&Tab;', '&lt;', '=', '==', '\t'],
    ...['href="', "href='", 'HREF="', 'src="', 'action="', 'formaction="', 'xlink:href="', 'poster="', 'title="', "title='"],
    ...['class="', 'onclick="', "ONMOUSEOVER='", 'on', 'srcdoc="', 'http-equiv="refresh" ', 'http-equiv="', 'content="', 'x=', 'y '],
    ...['"', "'", '" ', "' ", '">', "'>", '"/>', 'java', 'script', 'javascript:', ':', 'http://x/', '/path?q=', '#', ' '],
    ...['0;url=', '5; URL=', 'url=', ';', "'", '<script>', '</script>', '<SCRIPT type="module">', '</script ', '<style>', '</style>'],
    ...['<textarea>', '</textarea>', '<title>', '</title>', '<xmp>', '</xmp>', '<noscript>', '</noscript>', '<plaintext>', '</iframe>'],
    ...['<!--', '-->', '--!>', '-', '--', '<!-->', '<!doctype html>', '<![CDATA[', ']]>', 'var a = ', '`', '//', '/*', '*/', '${'],
]

/** Templates people write: a value in text, in a URL, in a list of attributes, in a script, in a refresh. */
const shapes: readonly (readonly Piece[])[] = [
    ['<p>', gap, '</p>'],
    ['<a href="', gap, '">x</a>'],
    ['<a href="', gap, gap, '">x</a>'],
    ['<a href=" ', gap, '">x</a>'],
    ['<a href="java', gap, '">x</a>'],
    ['<a href="&', gap, '">x</a>'],
    ["<img src='", gap, '/', gap, "'>"],
    ['<form action="', gap, '"><button formaction="', gap, '">'],
    ['<a ', gap, '>x</a>'],
    ['<a ', gap, gap, '>x</a>'],
    ['<a ', gap, 'nclick="go()">x</a>'],
    ['<meta ', gap, '>'],
    ['<meta http-equiv="refresh" content="', gap, '">'],
    ['<meta content="', gap, ';url=', gap, '" http-equiv="Refresh">'],
    ['<script>var a = ', gap, '</script>'],
    ['<script><!--<script>', gap, '</script>', gap, '--></script><a href="', gap, '">'],
    ['<title>', gap, '</title><a href="', gap, '">'],
    ['<textarea>', gap, '</textarea>', gap],
    ['<noscript><a title="', gap, '"></noscript>'],
    ['<div title="', gap, '" ', gap, '>', gap, '</div>'],
    ['<a x ', gap, '="', gap, '">'],
    ['<b', gap, '>x</b>'],
    // where a browser ends an element or a comment differs from where a naive reader would
    ['<textarea><', gap, '><a href="', gap, '">'],
    ['<title></', gap, '><a href="', gap, '">'],
    ['<title></titlex><a title="</title><a href=\'', gap, '\'>">'],
    ['<noscript><a title="</noscript><a href=\'', gap, '\'>">'],
    ['<xmp><a title="</xmp><a href=\'', gap, '\'>">'],
    ["<!--><a title='-->' href='", gap, "'>"],
    ['<script>x <!-', gap, '<script></script><a href="', gap, '">'],
]

const valuePieces: readonly string[] = [
    ...hostile,
    ...['<', '>', '"', "'", '`', '&', '&#106;', '#106;', '&colon;', 'colon;', 'javascript:', 'JaVaScRiPt:', 'java', 'script:'],
    ...['data:', 'vbscript:', ':', '\u0001', '\u007f', '\u2028', '\u2029', '\u00a0', '</script>', '<!--', '-->', '--', '-'],
    ...[' onclick=', 'onerror', 'alert(1)', '${', 'http://x', '0;url=', 'url=', ',', '</title>', '/title', '</textarea>', 'srcdoc'],
]

const keys: readonly string[] = [
    ...['href', 'HREF', 'src', 'title', 'class', 'onclick', 'ONCLICK', 'srcdoc', 'http-equiv', 'content', 'formaction'],
    ...['xlink:href', 'data-x', 'o', 'nclick', 'required', 'a b', 'x"y', 'x>', '__proto__'],
]

function scalar(random: Random): unknown {
    const kind = random.int(10)
    if (kind < 6) return random.string(valuePieces, 8)
    if (kind === 6) return random.pick([0, -1, 1.5, Number.NaN, 2 ** 53])
    if (kind === 7) return random.pick([null, undefined, true, false])
    if (kind === 8) return Array.from({ length: random.int(3) }, () => random.string(valuePieces, 4))
    return random.pick([
        'refresh',
        'javascript:alert(1)',
        '0;url=javascript:alert(1)',
        ' javascript:x',
        '#106;avascript:x',
        '/title',
        '/textarea',
    ])
}

/** Attribute objects that combine badly with what is next to them. */
const crafted: readonly Record<string, unknown>[] = [{ href: true }, { o: true }, { nclick: 'alert(1)' }, { 'http-equiv': 'refresh' }]

function value(random: Random): unknown {
    if (random.chance(0.05)) return random.pick(crafted)
    if (!random.chance(0.25)) return scalar(random)
    const object: Record<string, unknown> = {}
    for (let index = random.int(4); index > 0; index--) {
        const key = random.chance(0.8) ? random.pick(keys) : random.string(ascii, 4)
        const item = random.chance(0.3) ? true : scalar(random)
        Object.defineProperty(object, key, { value: item, enumerable: true, configurable: true, writable: true })
    }
    return object
}

interface Case {
    readonly strings: string[]
    readonly values: unknown[]
}

function template(random: Random): Case {
    const pieces: Piece[] = []
    for (let count = 1 + random.int(3); count > 0; count--) {
        if (random.chance(0.5)) pieces.push(...random.pick(shapes))
        else for (let index = random.int(8); index > 0; index--) pieces.push(random.chance(0.3) ? gap : random.pick(fragments))
    }
    const strings = ['']
    const values: unknown[] = []
    for (const piece of pieces) {
        if (piece === gap) {
            values.push(value(random))
            strings.push('')
        } else strings[strings.length - 1] += piece
    }
    return { strings, values }
}

function render(strings: readonly string[], values: readonly unknown[]): string {
    return html(Object.assign([...strings], { raw: [...strings] }), ...values).toString()
}

describe('html tag', () => {
    test('a hostile value is refused, or adds no element, no event handler and no unsafe URL', async () => {
        let rendered = 0
        await forAll(template, ({ strings, values }) => {
            let output: string
            try {
                output = render(strings, values)
            } catch (error) {
                assert.ok(error instanceof UnsafeInterpolationError, `threw ${String(error)}`)
                return
            }
            rendered++
            const { tags } = tokenize(output)
            const { tags: base } = tokenize(
                render(
                    strings,
                    values.map(() => null),
                ),
            )
            const shape = (list: Tag[]) => list.map((tag) => `${tag.end ? '/' : ''}${tag.name}`)
            assert.deepEqual(shape(tags), shape(base), `the values changed the elements of\n  ${output}`)
            for (const [index, tag] of tags.entries()) {
                const fixed = base[index]!.attributes
                for (const [name, written] of tag.attributes) {
                    const same = fixed.get(name) === written
                    if (name.startsWith('on') || name === 'srcdoc') {
                        assert.ok(same, `a value reached ${name}="${written}" in\n  ${output}`)
                    } else if (urlAttributes.includes(name) && !same) {
                        assert.ok(!unsafe(written), `an unsafe URL reached ${name}="${written}" in\n  ${output}`)
                    }
                }
                for (const name of fixed.keys()) {
                    if (name.startsWith('on') || name === 'srcdoc')
                        assert.ok(tag.attributes.has(name), `the values removed ${name} in\n  ${output}`)
                }
                const content = tag.attributes.get('content')
                if (tag.name === 'meta' && tag.attributes.get('http-equiv')?.toLowerCase() === 'refresh' && content !== undefined) {
                    const url = refreshUrl(content)
                    if (url !== null && fixed.get('content') !== content) {
                        assert.ok(!unsafe(url), `a refresh to an unsafe URL: ${content} in\n  ${output}`)
                    }
                }
            }
        })
        // the property means little if nearly every template is refused
        assert.ok(rendered > 0, 'no template rendered')
    })

    test('inside a script, a value is a JSON literal', async () => {
        /** Written `zq` as text, in an attribute and in a list of attributes; `{"zq":true}` in a script. */
        class Marker {
            readonly zq = true
            toString() {
                return 'zq'
            }
        }
        await forAll(template, ({ strings, values }) => {
            let output: string
            try {
                output = render(strings, values)
            } catch {
                return
            }
            const marked = render(
                strings,
                values.map(() => new Marker()),
            )
            for (const script of tokenize(marked).scripts) {
                assert.ok(
                    !script.replaceAll('{"zq":true}', '').includes('zq'),
                    `a value is not JSON in <script>${script}</script> of\n  ${output}`,
                )
            }
        })
    })
})
