// Fuzz tests for the `html` tag: templates assembled from static fragments with gaps in many places, filled with hostile
// values. Whatever comes in, `html` either refuses with UnsafeInterpolationError or writes markup in which the values
// add no element, give no event handler or srcdoc its value, and leave no URL with an unsafe scheme; inside a script each
// value is one JSON literal. The output is read by a tokenizer and tree builder written from the HTML standard (SVG and
// MathML content included), with scripting on and off, and compared with the same template rendered with every value
// null. Scripts are parsed as JavaScript by the parser vite uses.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { parseAst } from 'vite'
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

/**
 * Reads a tag from `index` (just after `<` or `</`). Returns the tag, or null at the end of the input, where reading
 * stopped, and whether the tag ends with `/>`.
 */
function readTag(input: string, index: number, end: boolean): [Tag | null, number, boolean] {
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
                else if (character === '>') return [{ end, name, attributes }, index + 1, false]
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
                    return [{ end, name, attributes }, index + 1, false]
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
                } else if (character === '>') return [{ end, name, attributes }, index + 1, false]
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
                    return [{ end, name, attributes }, index + 1, false]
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
                    return [{ end, name, attributes }, index + 1, false]
                } else current!.value += character
                break
            case 'afterQuoted':
                if (space.test(character)) state = 'before'
                else if (character === '/') state = 'selfClosing'
                else if (character === '>') return [{ end, name, attributes }, index + 1, false]
                else {
                    state = 'before'
                    index--
                }
                break
            case 'selfClosing':
                if (character === '>') return [{ end, name, attributes }, index + 1, true]
                state = 'before'
                index--
                break
        }
    }
    return [null, input.length, false]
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

const words = (text: string) => text.split(' ')

/** HTML start tags that end SVG and MathML content (as does <font> with color, face or size). */
const breakout = words(
    'b big blockquote body br center code dd div dl dt em embed h1 h2 h3 h4 h5 h6 head hr i img li listing menu meta nobr ol p pre ruby s small span strong strike sub sup table tt u ul var',
)
const specialHtml = words(
    'address applet area article aside base basefont bgsound blockquote body br button caption center col colgroup dd details dir div dl dt embed fieldset figcaption figure footer form frame frameset h1 h2 h3 h4 h5 h6 head header hgroup hr html iframe img input keygen li link listing main marquee menu meta nav noembed noframes noscript object ol p param plaintext pre script search section select source style summary table tbody td template textarea tfoot th thead title tr track ul wbr xmp',
)
const formattingNames = words('a b big code em font i nobr s small strike strong tt u')
const closesP = words(
    'address article aside blockquote center details dialog dir div dl fieldset figcaption figure footer header hgroup main menu nav ol p search section summary ul',
)
const heading = /^h[1-6]$/

interface Element {
    readonly name: string
    readonly namespace: 'html' | 'svg' | 'math'
    /** An HTML integration point, or a MathML text integration point. */
    readonly point: 'html' | 'text' | null
}
const marker = Symbol('marker')

/** In the scope boundaries and the special elements: the integration points. */
const foreignBoundary = (element: Element) =>
    element.namespace === 'svg'
        ? ['foreignobject', 'desc', 'title'].includes(element.name)
        : element.namespace === 'math' && ['mi', 'mo', 'mn', 'ms', 'mtext', 'annotation-xml'].includes(element.name)

interface Script {
    readonly type: string | undefined
    readonly text: string
}

/**
 * The start and end tags of a document fragment in <body>, the text of its HTML scripts (with their type), and the text
 * inside its SVG and MathML <script> and <style> elements, as a browser reads them with scripting on or off. It builds
 * the stack of open elements and the list of active formatting elements by the "in body" rules and the rules for SVG and
 * MathML content, for the elements the templates here use (no tables, no <template>, no <select>).
 */
function tokenize(input: string, scripting = true): { tags: Tag[]; scripts: Script[]; foreign: string[] } {
    const tags: Tag[] = []
    const scripts: Script[] = []
    const foreign: string[] = []
    const stack: Element[] = [
        { name: 'html', namespace: 'html', point: null },
        { name: 'body', namespace: 'html', point: null },
    ]
    const list: (Element | typeof marker)[] = []
    let form: Element | null = null
    const top = () => stack.at(-1)!
    const isHtml = (element: Element, ...names: string[]) => element.namespace === 'html' && names.includes(element.name)
    const special = (element: Element) => (element.namespace === 'html' ? specialHtml.includes(element.name) : foreignBoundary(element))
    const boundary = (element: Element, extra: string[]) =>
        element.namespace === 'html'
            ? ['applet', 'caption', 'html', 'table', 'td', 'th', 'marquee', 'object', 'template', ...extra].includes(element.name)
            : foreignBoundary(element)
    /** The index of the HTML element in scope that `match` accepts; -1 when there is none. */
    const scope = (match: (element: Element) => boolean, extra: string[] = []): number => {
        for (let index = stack.length - 1; index >= 0; index--) {
            const element = stack[index]!
            if (match(element)) return index
            if (boundary(element, extra)) return -1
        }
        return -1
    }
    const named = (name: string) => (element: Element) => isHtml(element, name)
    const push = (name: string, namespace: Element['namespace'] = 'html', point: Element['point'] = null) => {
        const element: Element = { name, namespace, point }
        stack.push(element)
        return element
    }
    const closeP = () => {
        const index = scope(named('p'), ['button'])
        if (index >= 0) stack.length = index
    }
    const reconstruct = () => {
        let at = list.length - 1
        const last = list[at]
        if (last === undefined || last === marker || stack.includes(last)) return
        while (at > 0) {
            const previous = list[at - 1]!
            if (previous === marker || stack.includes(previous)) break
            at--
        }
        for (; at < list.length; at++) list[at] = push((list[at] as Element).name)
    }
    /** The adoption agency algorithm; false where it says to act as for any other end tag. */
    const adoption = (subject: string): boolean => {
        const current = top()
        if (isHtml(current, subject) && !list.includes(current)) {
            stack.pop()
            return true
        }
        for (let outer = 0; outer < 8; outer++) {
            let at = list.length - 1
            while (at >= 0 && list[at] !== marker && (list[at] as Element).name !== subject) at--
            if (at < 0 || list[at] === marker) return outer > 0
            const element = list[at] as Element
            if (!stack.includes(element)) {
                list.splice(at, 1)
                return true
            }
            if (scope((candidate) => candidate === element) < 0) return true
            const furthest = stack.slice(stack.indexOf(element) + 1).find(special)
            if (furthest === undefined) {
                stack.length = stack.indexOf(element)
                list.splice(list.indexOf(element), 1)
                return true
            }
            const bookmark = Symbol('bookmark') as unknown as Element
            list.splice(list.indexOf(element) + 1, 0, bookmark)
            let node = furthest
            let last = furthest
            for (let inner = 1; ; inner++) {
                node = stack[stack.indexOf(node) - 1]!
                if (node === element) break
                if (inner > 3 && list.includes(node)) list.splice(list.indexOf(node), 1)
                if (!list.includes(node)) {
                    const above = stack[stack.indexOf(node) + 1]!
                    stack.splice(stack.indexOf(node), 1)
                    node = above
                    continue
                }
                const clone: Element = { ...node }
                list[list.indexOf(node)] = clone
                stack[stack.indexOf(node)] = clone
                node = clone
                if (last === furthest) {
                    list.splice(list.indexOf(bookmark), 1)
                    list.splice(list.indexOf(node) + 1, 0, bookmark)
                }
                last = node
            }
            const clone: Element = { ...element }
            list.splice(list.indexOf(element), 1)
            list[list.indexOf(bookmark)] = clone
            stack.splice(stack.indexOf(element), 1)
            stack.splice(stack.indexOf(furthest) + 1, 0, clone)
        }
        return true
    }
    const anyOtherEnd = (name: string) => {
        for (let index = stack.length - 1; index >= 0; index--) {
            const element = stack[index]!
            if (isHtml(element, name)) {
                stack.length = index
                return
            }
            if (special(element)) return
        }
    }
    /** An end tag by the "in body" rules. */
    const htmlEnd = (name: string): void => {
        if (name === 'body' || name === 'html') return
        if ([...closesP.filter((block) => block !== 'p'), 'pre', 'listing', 'button'].includes(name)) {
            const index = scope(named(name))
            if (index >= 0) stack.length = index
        } else if (name === 'form') {
            const node = form
            form = null
            if (node === null || scope((element) => element === node) < 0) return
            while (isHtml(top(), 'dd', 'dt', 'li', 'optgroup', 'option', 'p', 'rb', 'rp', 'rt', 'rtc')) stack.pop()
            stack.splice(stack.indexOf(node), 1)
        } else if (name === 'p') closeP()
        else if (name === 'li') {
            const index = scope(named('li'), ['ol', 'ul'])
            if (index >= 0) stack.length = index
        } else if (name === 'dd' || name === 'dt') {
            const index = scope(named(name))
            if (index >= 0) stack.length = index
        } else if (heading.test(name)) {
            const index = scope((element) => element.namespace === 'html' && heading.test(element.name))
            if (index >= 0) stack.length = index
        } else if (formattingNames.includes(name)) {
            if (!adoption(name)) anyOtherEnd(name)
        } else if (['applet', 'marquee', 'object'].includes(name)) {
            const index = scope(named(name))
            if (index < 0) return
            stack.length = index
            while (list.length > 0 && list.pop() !== marker);
        } else if (name === 'br') reconstruct()
        else anyOtherEnd(name)
    }
    /** A start tag by the "in body" rules. Returns the element whose content is not markup, if any. */
    const htmlStart = (tag: Tag, selfClosing: boolean): string => {
        const name = tag.name
        if (words('html body head frame frameset caption col colgroup tbody td tfoot th thead tr').includes(name)) return ''
        if (words('base basefont bgsound link meta param source track').includes(name)) return ''
        if (['script', 'title', 'style', 'noframes', 'textarea', 'iframe', 'noembed'].includes(name)) {
            push(name)
            return name
        }
        if (name === 'noscript' && scripting) {
            push(name)
            return name
        }
        if ([...closesP, 'pre', 'listing'].includes(name)) {
            closeP()
            push(name)
        } else if (heading.test(name)) {
            closeP()
            if (top().namespace === 'html' && heading.test(top().name)) stack.pop()
            push(name)
        } else if (name === 'form') {
            if (form !== null) return ''
            closeP()
            form = push(name)
        } else if (name === 'li' || name === 'dd' || name === 'dt') {
            const names = name === 'li' ? ['li'] : ['dd', 'dt']
            for (let index = stack.length - 1; index >= 0; index--) {
                const element = stack[index]!
                if (element.namespace === 'html' && names.includes(element.name)) {
                    stack.length = index
                    break
                }
                if (special(element) && !isHtml(element, 'address', 'div', 'p')) break
            }
            closeP()
            push(name)
        } else if (name === 'plaintext') {
            closeP()
            push(name)
            return name
        } else if (name === 'button') {
            const index = scope(named('button'))
            if (index >= 0) stack.length = index
            reconstruct()
            push(name)
        } else if (formattingNames.includes(name)) {
            if (name === 'a') {
                let at = list.length - 1
                while (at >= 0 && list[at] !== marker && (list[at] as Element).name !== 'a') at--
                const open = at >= 0 && list[at] !== marker ? (list[at] as Element) : null
                if (open !== null) {
                    adoption('a')
                    if (list.includes(open)) list.splice(list.indexOf(open), 1)
                    if (stack.includes(open)) stack.splice(stack.indexOf(open), 1)
                }
            }
            reconstruct()
            if (name === 'nobr' && scope(named('nobr')) >= 0) {
                adoption('nobr')
                reconstruct()
            }
            list.push(push(name))
        } else if (['applet', 'marquee', 'object'].includes(name)) {
            reconstruct()
            push(name)
            list.push(marker)
        } else if (words('area br embed img image keygen wbr input').includes(name)) reconstruct()
        else if (name === 'hr') closeP()
        else if (name === 'xmp') {
            closeP()
            reconstruct()
            push(name)
            return name
        } else if (name === 'option' || name === 'optgroup') {
            if (isHtml(top(), 'option')) stack.pop()
            reconstruct()
            push(name)
        } else if (name === 'svg' || name === 'math') {
            reconstruct()
            if (!selfClosing) push(name, name)
        } else {
            reconstruct()
            push(name)
        }
        return ''
    }
    /** Whether a start tag (or text, with no name) is read by HTML's rules. */
    const htmlRules = (name: string | null) => {
        const node = top()
        if (node.namespace === 'html' || node.point === 'html') return true
        if (node.point === 'text') return name === null || (name !== 'mglyph' && name !== 'malignmark')
        return node.namespace === 'math' && node.name === 'annotation-xml' && name === 'svg'
    }
    const leaveForeign = () => {
        while (top().namespace !== 'html' && top().point === null) stack.pop()
    }
    const start = (tag: Tag, selfClosing: boolean): string => {
        if (htmlRules(tag.name)) return htmlStart(tag, selfClosing)
        if (breakout.includes(tag.name) || (tag.name === 'font' && ['color', 'face', 'size'].some((name) => tag.attributes.has(name)))) {
            leaveForeign()
            return htmlStart(tag, selfClosing)
        }
        const namespace = top().namespace as 'svg' | 'math'
        const encoding = lower(tag.attributes.get('encoding') ?? '')
        const point =
            namespace === 'svg'
                ? ['foreignobject', 'desc', 'title'].includes(tag.name)
                    ? 'html'
                    : null
                : ['mi', 'mo', 'mn', 'ms', 'mtext'].includes(tag.name)
                  ? 'text'
                  : tag.name === 'annotation-xml' && (encoding === 'text/html' || encoding === 'application/xhtml+xml')
                    ? 'html'
                    : null
        if (!selfClosing) push(tag.name, namespace, point)
        return ''
    }
    const end = (name: string): void => {
        if (name === 'p' || name === 'br') leaveForeign()
        let index = stack.length - 1
        // by SVG and MathML's rules: up to the first HTML element, which is closed by HTML's rules
        while (stack[index]!.namespace !== 'html' && stack[index]!.name !== name) index--
        if (stack[index]!.namespace === 'html') htmlEnd(name)
        else stack.length = index
    }
    /** Text outside a tag: by HTML's rules it opens again the formatting elements that were closed out of order. */
    const text = (from: number, to: number) => {
        if (to <= from) return
        const node = top()
        if (node.namespace !== 'html' && (node.name === 'script' || node.name === 'style') && node.point === null)
            foreign.push(input.slice(from, to))
        if (htmlRules(null)) reconstruct()
    }

    let index = 0
    /** After a start tag of these, the content is text up to the element's end tag. */
    let raw = ''
    let type: string | undefined
    while (index < input.length) {
        if (raw === 'plaintext') break
        if (raw === 'script') {
            const close = scriptEnd(input, index)
            scripts.push({ type, text: input.slice(index, close === -1 ? undefined : close) })
            if (close === -1) break
            index = close
            raw = ''
        } else if (raw !== '') {
            let close = index
            while (close < input.length && !(input[close] === '<' && tagAt(input, close, `</${raw}`))) close++
            if (close >= input.length) break
            index = close
            raw = ''
        }
        const open = input.indexOf('<', index)
        text(index, open === -1 ? input.length : open)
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
            } else if (input.startsWith('[CDATA[', open + 2) && top().namespace !== 'html') {
                const close = input.indexOf(']]>', open + 9)
                text(open + 9, close === -1 ? input.length : close)
                if (close === -1) break
                index = close + 3
            } else index = toClose()
        } else if (next === '?') index = toClose()
        else if (next === '/') {
            const after = input[open + 2]
            if (after === undefined) break
            if (after === '>') index = open + 3
            else if (alpha.test(after)) {
                const [tag, stop] = readTag(input, open + 2, true)
                if (tag !== null) {
                    tags.push(tag)
                    end(tag.name)
                }
                index = stop
            } else index = toClose()
        } else if (next !== undefined && alpha.test(next)) {
            const [tag, stop, selfClosing] = readTag(input, open + 1, false)
            if (tag !== null) {
                tags.push(tag)
                raw = start(tag, selfClosing)
                type = tag.attributes.get('type')
            }
            index = stop
        } else {
            text(open, open + 1)
            index = open + 1
        }
    }
    return { tags, scripts, foreign }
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
    ...['<svg>', '</svg>', '<svg ', '<math>', '</math>', '<foreignObject>', '</foreignObject>', '<desc>', '</desc>', '<g>', '</g>'],
    ...['<mi>', '</mi>', '<mtext>', '<mglyph>', '<annotation-xml encoding="text/html">', '<annotation-xml>', '</annotation-xml>'],
    ...['<font color=red>', '<font>', '</font>', '<i>', '</i>', '</a>', '<li>', '<ul>', '<span>', '</span>', '<g/>', '<svg/>'],
    ...['<animate attributeName="href" ', '<set ', 'values="', 'to="', 'from="', 'by="', '<script type="application/json">'],
    ...['"; ', 'f(', ')', '(', '{', '}', '}`', '+', 'if (a) ', 'return ', '/x/', '\\', '\\"', '\n'],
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
    // SVG and MathML: markup where HTML has raw text, and integration points where HTML rules apply again
    ['<svg><a href="', gap, '">x</a></svg>'],
    ['<svg><title><a href="', gap, '">x</a></title></svg>'],
    ['<svg><textarea><a href="', gap, '">'],
    ['<math><noembed><a href="', gap, '">'],
    ['<svg><script>', gap, '</script></svg>'],
    ['<svg><style>', gap, '</style></svg>'],
    ['<svg><![CDATA[', gap, ']]><a href="', gap, '">'],
    ['<svg><style><a title="</style><a href=\'', gap, '\'>">'],
    ['<svg><foreignObject><p>', gap, '</p></foreignObject><a href="', gap, '">'],
    ['<svg><desc><style><a title="</style><a href=\'', gap, '\'>"></desc>'],
    ['<math><mi><a title="', gap, '"></a></mi><mglyph><style>', gap, '</style></math>'],
    ['<math><annotation-xml encoding="', gap, '"><style><a href="', gap, '">'],
    ['<math><annotation-xml encoding="text/html"><svg><style>', gap, '</style>'],
    ['<svg><animate attributeName="href" values="', gap, '"/></svg>'],
    ['<svg><set attributeName="href" to="', gap, '"/><animate ', gap, '/>'],
    ['<svg><p><style>', gap, '</style>'],
    ['<svg><font ', gap, '><style><a href="', gap, '">'],
    ['<p><b></p><svg><foreignObject>x</foreignObject><style><a href="', gap, '">'],
    ['<svg><foreignObject><p><b></p>x</foreignObject><style><a title="</style><a href=\'', gap, '\'>">'],
    ['<svg><desc><i><div></i></desc><title><a title="</title><a href=\'', gap, '\'>">'],
    ['<span><svg><g></span><textarea><a title="</textarea><a href=\'', gap, '\'>">'],
    // <noscript> holds text with scripting on and markup with scripting off
    ['<noscript><a title="', gap, '"></a></noscript><a href="', gap, '">'],
    ['<noscript><style></noscript><a title="', gap, '">'],
    ['<noscript><!--</noscript><a href="', gap, '">-->'],
    // scripts: a value is one JSON literal, never inside a string, a comment or a regular expression
    ['<script>var s = "', gap, '"</script>'],
    ['<script>f(', gap, ', `a${', gap, '}b`)</script>'],
    ['<script>if (a) /', gap, '/.test(b)</script>'],
    ['<script>a = b\n/', gap, '/g.exec(c)</script>'],
    ['<script>x = a++ / ', gap, ' / 2</script>'],
    ['<script>// ', gap, '\nf(', gap, ')</script>'],
    ['<script>x = typeof / ', gap, ' /.source</script>'],
    ['<script>if (a) {} / ', gap, ' /.test(b)</script>'],
    ['<script type="module">export default / ', gap, ' /</script>'],
    ['<script type="application/json">', gap, '</script>'],
    ['<script type="module">import x from "y"; x(', gap, ')</script>'],
    ['<script type="text/x-template"><a href="', gap, '"></script>'],
]

const valuePieces: readonly string[] = [
    ...hostile,
    ...['<', '>', '"', "'", '`', '&', '&#106;', '#106;', '&colon;', 'colon;', 'javascript:', 'JaVaScRiPt:', 'java', 'script:'],
    ...['data:', 'vbscript:', ':', '\u0001', '\u007f', '\u2028', '\u2029', '\u00a0', '</script>', '<!--', '-->', '--', '-'],
    ...[' onclick=', 'onerror', 'alert(1)', '${', 'http://x', '0;url=', 'url=', ',', '</title>', '/title', '</textarea>', 'srcdoc'],
    ...[']]>', ']', 'text/html', '</noscript>', '</svg>', '/', '*/', '\\', '\n', ';javascript:x', 'x;'],
]

const keys: readonly string[] = [
    ...['href', 'HREF', 'src', 'title', 'class', 'onclick', 'ONCLICK', 'srcdoc', 'http-equiv', 'content', 'formaction'],
    ...['values', 'to', 'from', 'by', 'encoding', 'color', 'face', 'size', 'type'],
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
const crafted: readonly Record<string, unknown>[] = [
    { href: true },
    { o: true },
    { nclick: 'alert(1)' },
    { 'http-equiv': 'refresh' },
    { values: 'x;javascript:alert(1)' },
    { to: 'javascript:alert(1)' },
    { color: 'red' },
    { encoding: 'text/html' },
]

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

/** Where a template may start: inside SVG or MathML, an integration point, or <noscript>. */
const openers: readonly string[] = [
    ...['<svg>', '<math>', '<svg><foreignObject>', '<svg><desc>', '<svg><title>', '<math><mi>', '<math><mtext><mglyph>'],
    ...['<math><annotation-xml encoding="text/html">', '<math><annotation-xml encoding="TEXT/HTML">', '<math><annotation-xml>'],
    ...['<math><annotation-xml><svg>', '<math><mrow><svg>', '<svg><font color=red>', '<svg><font>', '<svg><foreignObject/>'],
    ...['<math><mi/>', '<noscript>', '<svg><g><foreignObject><p>', '<svg><desc><b>'],
]

function template(random: Random): Case {
    const pieces: Piece[] = []
    if (random.chance(0.4)) pieces.push(random.pick(openers))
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

/** How a browser runs a script of this type: as a classic script, a module, JSON, or not at all (a data block). */
function scriptKind(type: string | undefined): 'script' | 'module' | 'json' | null {
    const read = lower((type ?? '').replace(/^[\t\n\f\r ]+|[\t\n\f\r ]+$/g, ''))
    if (read === '' || ['text/javascript', 'application/javascript', 'text/ecmascript', 'module'].includes(read))
        return read === 'module' ? 'module' : 'script'
    if (['importmap', 'speculationrules', 'application/json', 'application/ld+json'].includes(read)) return 'json'
    return null
}

/** The offsets at which an object literal starts in a script, or null when the script is not valid JavaScript. */
function objectStarts(text: string, kind: 'script' | 'module' | 'json'): Set<number> | null {
    const source = kind === 'json' ? `(${text}\n)` : text
    let program: unknown
    try {
        program = parseAst(source, { sourceType: kind === 'module' ? 'module' : 'script', lang: 'js' } as never)
    } catch {
        return null
    }
    const starts = new Set<number>()
    const shift = kind === 'json' ? 1 : 0
    const visit = (node: unknown): void => {
        if (node === null || typeof node !== 'object') return
        const record = node as { type?: unknown; start?: unknown }
        if (record.type === 'ObjectExpression' && typeof record.start === 'number') starts.add(record.start - shift)
        for (const item of Object.values(node)) visit(item)
    }
    visit(program)
    return starts
}

const readings = [true, false]
const shape = (list: Tag[]) => list.map((tag) => `${tag.end ? '/' : ''}${tag.name}`)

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
            const nulls = render(
                strings,
                values.map(() => null),
            )
            for (const scripting of readings) {
                const reading = `with scripting ${scripting ? 'on' : 'off'}`
                const { tags } = tokenize(output, scripting)
                const { tags: base } = tokenize(nulls, scripting)
                assert.deepEqual(shape(tags), shape(base), `the values changed the elements ${reading} of\n  ${output}`)
                for (const [index, tag] of tags.entries()) {
                    const fixed = base[index]!.attributes
                    for (const [name, written] of tag.attributes) {
                        const same = fixed.get(name) === written
                        if (name.startsWith('on') || name === 'srcdoc') {
                            assert.ok(same, `a value reached ${name}="${written}" ${reading} in\n  ${output}`)
                        } else if (urlAttributes.includes(name) && !same) {
                            assert.ok(!unsafe(written), `an unsafe URL reached ${name}="${written}" ${reading} in\n  ${output}`)
                        } else if (
                            ['animate', 'set', 'animatemotion', 'animatetransform'].includes(tag.name) &&
                            ['to', 'from', 'by', 'values'].includes(name) &&
                            !same
                        ) {
                            // `values` is a list of values; to, from and by hold one each
                            const urls = name === 'values' ? written.split(';') : [written]
                            assert.ok(!urls.some(unsafe), `an unsafe URL reached ${name}="${written}" ${reading} in\n  ${output}`)
                        }
                    }
                    for (const name of fixed.keys()) {
                        if (name.startsWith('on') || name === 'srcdoc')
                            assert.ok(tag.attributes.has(name), `the values removed ${name} ${reading} in\n  ${output}`)
                    }
                    const content = tag.attributes.get('content')
                    if (tag.name === 'meta' && tag.attributes.get('http-equiv')?.toLowerCase() === 'refresh' && content !== undefined) {
                        const url = refreshUrl(content)
                        if (url !== null && fixed.get('content') !== content) {
                            assert.ok(!unsafe(url), `a refresh to an unsafe URL: ${content} ${reading} in\n  ${output}`)
                        }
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
        let parsed = 0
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
            for (const scripting of readings) {
                const { scripts, foreign } = tokenize(marked, scripting)
                for (const script of scripts) {
                    const where = `<script>${script.text}</script> of\n  ${output}`
                    assert.ok(!script.text.replaceAll('{"zq":true}', '').includes('zq'), `a value is not JSON in ${where}`)
                    const kind = scriptKind(script.type)
                    if (kind === null || !script.text.includes('zq')) continue
                    const starts = objectStarts(script.text, kind)
                    if (starts === null) continue
                    parsed++
                    for (let at = script.text.indexOf('{"zq":true}'); at !== -1; at = script.text.indexOf('{"zq":true}', at + 1)) {
                        assert.ok(starts.has(at), `a value is not an object literal in the JavaScript of ${where}`)
                    }
                }
                for (const text of foreign)
                    assert.ok(!text.includes('zq'), `a value reached an SVG or MathML script or style: ${text} in\n  ${output}`)
            }
        })
        assert.ok(parsed > 0, 'no script with a value parsed')
    })
})
