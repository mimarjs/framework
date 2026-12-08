// The `html` tagged template. Each interpolated value is escaped for the place it lands in: element text, a quoted
// attribute (the whole value of href, src, action and the like is checked as a URL), a <script> (inserted as JSON), or
// an attribute list (an object of attributes). Places where no escaping is safe (tag names, event handler attributes,
// srcdoc, unquoted attributes, comments, <style>) refuse values with an error that says what to do instead.
// `html.raw()` is the only way around the escaping.
//
// To know where each value lands, the static parts are read as a browser's tokenizer reads them: tags, attributes,
// comments, and the elements whose content is not markup (<script>, <style>, <textarea>, <title> and the like).
import { MimarError } from '../errors/index.ts'
import { escapeHtml } from '../str/index.ts'

/** Markup that is already safe: inserted as it is. Made only by `html` and `html.raw()`. */
export class Html {
    readonly #text: string

    constructor(text: string) {
        this.#text = text
    }

    toString(): string {
        return this.#text
    }

    toJSON(): string {
        return this.#text
    }
}

export function isHtml(value: unknown): value is Html {
    return value instanceof Html
}

/** Thrown for a value interpolated where it cannot be made safe. */
export class UnsafeInterpolationError extends MimarError {
    constructor(message: string) {
        super('E_UNSAFE_INTERPOLATION', message)
    }
}

/** A value in a quoted attribute. */
interface AttributePlace {
    readonly kind: 'attribute'
    /** How the whole value is checked once it is written: as a URL, as a refresh (`5; url=…`), or not at all. */
    check: 'url' | 'refresh' | null
    /** For the attribute's first value: how many static characters come between the opening quote and it. */
    before: number | null
    /** For the attribute's last value: how many static characters come between it and the closing quote. */
    after: number | null
}

/** An object of attributes inside a tag. */
interface AttributesPlace {
    readonly kind: 'attributes'
    /** Inside <meta http-equiv="refresh">: a content attribute is checked as a refresh. */
    refresh: boolean
}

type Place = { kind: 'text' } | AttributePlace | AttributesPlace | { kind: 'script' } | { kind: 'refused'; reason: string }

type Mode = 'text' | 'tag' | 'name' | 'afterName' | 'beforeValue' | 'quoted' | 'unquoted' | 'raw' | 'comment' | 'declaration'

/** Attributes whose value is a URL: the whole value must have a safe scheme. */
const urlAttributes: readonly string[] = Object.freeze([
    'href',
    'src',
    'action',
    'formaction',
    'cite',
    'poster',
    'background',
    'data',
    'manifest',
    'ping',
    'srcset',
    'xlink:href',
    'longdesc',
    'icon',
])

/** Elements whose content is not markup: it ends only at the element's own end tag (<plaintext> never ends). */
const rawElements: readonly string[] = Object.freeze([
    'script',
    'style',
    'textarea',
    'title',
    'xmp',
    'iframe',
    'noembed',
    'noframes',
    'noscript',
    'plaintext',
])

/** HTML's white space. Other spaces, such as U+00A0, are part of names and values. */
const space = /[\t\n\f\r ]/

const unsafeUrl = 'about:invalid#unsafe'

const tagName =
    'A value cannot be a tag name. Write the tag out, or choose between two templates. (A "<" just before a value in text is written &lt;.)'

const srcdoc =
    'A value cannot go in srcdoc: its text is a whole page, which escaping cannot make safe. Serve the page at its own URL and use src="…".'

/**
 * Whether `text` holds `tag` (such as `</script`) at `index`, followed by white space, `/` or `>`. At the end of the
 * part it counts unless `followed` is set: the value that comes next could end the name.
 */
function tagAt(text: string, index: number, tag: string, followed = false): boolean {
    if (text.slice(index, index + tag.length).toLowerCase() !== tag) return false
    const next = text[index + tag.length]
    return next === undefined ? !followed : space.test(next) || next === '/' || next === '>'
}

/** Walks the static parts of a template and says, for each gap, where the value lands. */
function places(strings: readonly string[]): Place[] {
    const result: Place[] = []
    let mode: Mode = 'text'
    let tag = ''
    let closing = false
    /** The tag name was the last thing read: a value here would continue it. */
    let named = false
    let attribute = ''
    let quote = ''
    /** Where the value of the attribute being read starts in the current part. */
    let valueAt = 0
    /** The last value placed in the attribute being read, until its closing quote. */
    let open: AttributePlace | null = null
    /** The tag's http-equiv (the first one counts), `refresh` when it holds a value; null without one. */
    let equiv: string | null = null
    /** The tag's content values and attribute objects: checked as a refresh in <meta http-equiv="refresh">. */
    let contents: (AttributePlace | AttributesPlace)[] = []
    let raw = ''
    /** Inside <script>: after `<!--`, and after `<!-- … <script>`, where a </script> does not end the element. */
    let escaping: 'none' | 'escaped' | 'double' = 'none'

    const openTag = (name: string, end: boolean): Mode => {
        tag = name.toLowerCase()
        closing = end
        named = true
        equiv = null
        contents = []
        return 'tag'
    }

    /** The tag is complete: a <meta http-equiv="refresh"> has its content checked. */
    const endTag = () => {
        if (tag !== 'meta' || closing || equiv !== 'refresh') return
        for (const place of contents) {
            if (place.kind === 'attribute') place.check = 'refresh'
            else place.refresh = true
        }
    }

    /** The mode after a tag's `>`: the raw content of script, style, textarea, title and the like, or text. */
    const afterTag = (): Mode => {
        endTag()
        if (!closing && rawElements.includes(tag)) {
            raw = tag
            escaping = 'none'
            return 'raw'
        }
        return 'text'
    }

    for (let part = 0; part < strings.length; part++) {
        const text = strings[part]!
        for (let index = 0; index < text.length; index++) {
            const character = text[index]!
            switch (mode) {
                case 'text': {
                    if (character !== '<') break
                    const next = text[index + 1]
                    if (text.startsWith('!--', index + 1)) {
                        // `<!-->` and `<!--->` are whole, empty comments
                        const empty = /^!---?>/.exec(text.slice(index + 1))
                        if (empty === null) mode = 'comment'
                        index += empty === null ? 3 : empty[0].length
                    } else if (next === '!' || next === '?') {
                        // a doctype, `<![CDATA[`, `<?…>` and the like: a comment up to `>`
                        mode = 'declaration'
                    } else {
                        const match = /^(\/?)([a-zA-Z][^\t\n\f\r />]*)/.exec(text.slice(index + 1))
                        if (match !== null) {
                            mode = openTag(match[2]!, match[1] === '/')
                            index += match[0].length
                        } else if (next === '/' && index + 2 < text.length) {
                            // `</>` is dropped; `</` followed by anything but a letter is a comment up to `>`
                            if (text[index + 2] === '>') index += 2
                            else mode = 'declaration'
                        }
                    }
                    break
                }
                case 'comment':
                    if (text.startsWith('-->', index)) {
                        mode = 'text'
                        index += 2
                    } else if (text.startsWith('--!>', index)) {
                        mode = 'text'
                        index += 3
                    }
                    break
                case 'declaration':
                    if (character === '>') mode = 'text'
                    break
                case 'raw':
                    if (raw === 'script') {
                        if (character === '>') {
                            if (escaping !== 'none' && text.slice(Math.max(0, index - 2), index) === '--') escaping = 'none'
                        } else if (character !== '<') {
                            // nothing changes
                        } else if (escaping === 'none' && text.startsWith('<!--', index)) {
                            escaping = 'escaped'
                            index += 3
                        } else if (escaping !== 'double' && tagAt(text, index, '</script')) {
                            mode = openTag('script', true)
                            index += 7
                        } else if (escaping === 'escaped' && tagAt(text, index, '<script', true)) {
                            escaping = 'double'
                            index += 7
                        } else if (escaping === 'double' && tagAt(text, index, '</script', true)) {
                            escaping = 'escaped'
                            index += 8
                        }
                    } else if (raw !== 'plaintext' && character === '<' && tagAt(text, index, `</${raw}`)) {
                        mode = openTag(raw, true)
                        index += raw.length + 1
                    }
                    break
                case 'tag':
                    named = false
                    if (character === '>') mode = afterTag()
                    else if (!space.test(character) && character !== '/') {
                        attribute = character.toLowerCase()
                        mode = 'name'
                    }
                    break
                case 'name':
                    if (character === '=') mode = 'beforeValue'
                    else if (character === '>') mode = afterTag()
                    else if (space.test(character)) mode = 'afterName'
                    else if (character === '/') mode = 'tag'
                    else attribute += character.toLowerCase()
                    break
                case 'afterName':
                    if (character === '=') mode = 'beforeValue'
                    else if (character === '>') mode = afterTag()
                    else if (character === '/') mode = 'tag'
                    else if (!space.test(character)) {
                        attribute = character.toLowerCase()
                        mode = 'name'
                    }
                    break
                case 'beforeValue':
                    if (character === '"' || character === "'") {
                        quote = character
                        valueAt = index + 1
                        open = null
                        mode = 'quoted'
                    } else if (character === '>') mode = afterTag()
                    else if (!space.test(character)) {
                        valueAt = index
                        mode = 'unquoted'
                    }
                    break
                case 'quoted':
                    if (character === quote) {
                        if (open !== null) open.after = index
                        else if (attribute === 'http-equiv') equiv ??= decodeReferences(text.slice(valueAt, index)).toLowerCase()
                        open = null
                        mode = 'tag'
                    }
                    break
                case 'unquoted':
                    if (space.test(character) || character === '>') {
                        if (attribute === 'http-equiv') equiv ??= decodeReferences(text.slice(valueAt, index)).toLowerCase()
                        mode = character === '>' ? afterTag() : 'tag'
                    }
                    break
            }
        }
        if (part === strings.length - 1) break
        switch (mode) {
            case 'text':
                result.push(/<\/?$/.test(text) ? { kind: 'refused', reason: tagName } : { kind: 'text' })
                break
            case 'tag':
            case 'afterName': {
                if (named) {
                    result.push({ kind: 'refused', reason: tagName })
                    break
                }
                const place: AttributesPlace = { kind: 'attributes', refresh: false }
                contents.push(place)
                result.push(place)
                // The object's attributes come next: what follows starts after them.
                mode = 'tag'
                break
            }
            case 'quoted': {
                if (attribute.startsWith('on')) {
                    result.push({
                        kind: 'refused',
                        reason: `A value cannot go in the event handler attribute ${attribute}: no escaping makes that safe. Put the value in a data- attribute and read it from a script.`,
                    })
                    break
                }
                if (attribute === 'srcdoc') {
                    result.push({ kind: 'refused', reason: srcdoc })
                    break
                }
                const place: AttributePlace = {
                    kind: 'attribute',
                    check: urlAttributes.includes(attribute) ? 'url' : null,
                    before: open === null ? text.length - valueAt : null,
                    after: null,
                }
                if (attribute === 'content') contents.push(place)
                if (attribute === 'http-equiv') equiv ??= 'refresh'
                open = place
                result.push(place)
                break
            }
            case 'name':
                result.push({
                    kind: 'refused',
                    reason: `A value cannot be part of an attribute name (${attribute}…). Pass an object of attributes instead: <div \${{ [name]: value }}>.`,
                })
                break
            case 'beforeValue':
            case 'unquoted':
                result.push({ kind: 'refused', reason: `The attribute ${attribute} needs quotes around its value: ${attribute}="\${…}".` })
                break
            case 'comment':
                result.push({ kind: 'refused', reason: 'A value cannot go inside an HTML comment.' })
                break
            case 'declaration':
                result.push({ kind: 'refused', reason: 'A value cannot go inside <!…> or <?…>.' })
                break
            case 'raw':
                if (raw === 'script') {
                    if (/["'`]$/.test(text) || /^["'`]/.test(strings[part + 1]!)) {
                        result.push({
                            kind: 'refused',
                            reason: `A value inside <script> is inserted as a complete JSON literal, quotes included: remove the quotes around \${…}.`,
                        })
                    } else if (text.endsWith('<!-')) {
                        result.push({ kind: 'refused', reason: 'A value cannot follow "<!-" inside <script>.' })
                    } else result.push({ kind: 'script' })
                } else if (raw === 'style') {
                    result.push({ kind: 'refused', reason: 'A value cannot go inside <style>. Use a class, or a style="…" attribute.' })
                } else if (/<(\/[a-zA-Z]*)?$/.test(text)) {
                    // the value could complete the element's end tag
                    result.push({ kind: 'refused', reason: tagName })
                } else result.push({ kind: 'text' })
                break
        }
    }
    if (mode === 'quoted' && open !== null) open.after = strings.at(-1)!.length
    if (mode !== 'text' && mode !== 'raw' && mode !== 'comment' && mode !== 'declaration') endTag()
    return result
}

/** A URL with a scheme other than http, https, mailto, tel or cid (or none) is unsafe. */
function hasSafeScheme(value: string): boolean {
    // Browsers ignore control characters and spaces inside a scheme (`java\tscript:`), so the check does too.
    const compact = [...value].filter((character) => character > ' ' && character !== '\u007f').join('')
    const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(compact)
    return scheme === null || ['http', 'https', 'mailto', 'tel', 'cid'].includes(scheme[1]!.toLowerCase())
}

/**
 * A URL attribute's value with a scheme other than http, https, mailto, tel or cid becomes `about:invalid#unsafe`.
 * `cid:` names a part of the same mail message (an inline image); a browser resolves it to nothing.
 */
export function safeUrl(value: string): string {
    return hasSafeScheme(value) ? value : unsafeUrl
}

/** The named character references that make characters a scheme check must see. No other one makes ASCII letters. */
const references: Readonly<Record<string, string>> = Object.freeze({
    Tab: '\t',
    NewLine: '\n',
    colon: ':',
    plus: '+',
    period: '.',
    fjlig: 'fj',
})

/** An attribute value as written in markup, with the character references a scheme check needs read. */
function decodeReferences(text: string): string {
    return text.replace(/&#(\d+);?|&#x([\da-f]+);?|&([a-z][a-z\d]*);/gi, (whole, decimal?: string, hex?: string, name?: string) => {
        if (name !== undefined) return Object.hasOwn(references, name) ? references[name]! : whole
        const code = decimal === undefined ? Number.parseInt(hex!, 16) : Number.parseInt(decimal, 10)
        // Only ASCII matters to a scheme; anything else stands in as U+FFFD.
        return code > 0 && code < 0x80 ? String.fromCharCode(code) : '\uFFFD'
    })
}

/** The URL a refresh (`5; url=/next`) goes to, read as browsers read it; null when it goes nowhere else. */
function refreshUrl(content: string): string | null {
    const time = /^[\t\n\f\r ]*(?=[\d.])[\d.]*(?:$|(?=[\t\n\f\r ;,])[\t\n\f\r ]*[;,]?[\t\n\f\r ]*)/.exec(content)
    if (time === null) return null
    let url = content.slice(time[0].length)
    if (url === '') return null
    const prefix = /^url[\t\n\f\r ]*=[\t\n\f\r ]*/i.exec(url)
    // Browsers drop quotes around the URL, unless it starts with a `u` that is not `url=`.
    const unquote = prefix !== null || !/^u/i.test(url)
    if (prefix !== null) url = url.slice(prefix[0].length)
    if (unquote && (url[0] === '"' || url[0] === "'")) {
        const end = url.indexOf(url[0], 1)
        url = url.slice(1, end === -1 ? undefined : end)
    }
    return url
}

/** Whether a whole attribute value passes its check. */
function passes(check: 'url' | 'refresh', value: string): boolean {
    const url = check === 'url' ? value : refreshUrl(value)
    return url === null || hasSafeScheme(url)
}

/** A value as a JavaScript literal that cannot end the <script> element it is in. */
function scriptValue(value: unknown): string {
    if (isHtml(value))
        throw new UnsafeInterpolationError('Markup cannot go inside <script>. Interpolate the data itself; it is inserted as JSON.')
    return (JSON.stringify(value) ?? 'null')
        .replace(/</g, '\\u003c')
        .replace(/>/g, '\\u003e')
        .replace(/&/g, '\\u0026')
        .replace(/\u2028/g, '\\u2028')
        .replace(/\u2029/g, '\\u2029')
}

function textValue(value: unknown): string {
    if (value === null || value === undefined || value === false) return ''
    if (isHtml(value)) return value.toString()
    if (Array.isArray(value)) return value.map(textValue).join('')
    return escapeHtml(String(value))
}

/** An attribute value before escaping: lists are joined with spaces; null, undefined and false are empty. */
function attributeText(value: unknown): string {
    if (value === null || value === undefined || value === false) return ''
    return Array.isArray(value) ? value.map(String).join(' ') : String(value)
}

/** An object of attributes: `true` writes the bare name, `false`, null and undefined leave it out. */
function attributesValue(value: unknown, refresh: boolean): string {
    if (value === null || value === undefined || value === false) return ''
    if (isHtml(value)) return value.toString()
    if (typeof value !== 'object' || Array.isArray(value)) {
        throw new UnsafeInterpolationError(
            'Inside a tag, interpolate an object of attributes: <input ${{ name: "email", required: true }}>.',
        )
    }
    const entries = Object.entries(value)
    const equiv = entries.find(([key]) => key.toLowerCase() === 'http-equiv')
    const refreshing = refresh || (equiv !== undefined && attributeText(equiv[1]).toLowerCase() === 'refresh')
    const output: string[] = []
    for (const [key, item] of entries) {
        const name = key.toLowerCase()
        if (!/^[a-z_:][\w:.-]*$/.test(name)) throw new UnsafeInterpolationError(`"${key.slice(0, 40)}" is not an attribute name.`)
        if (name.startsWith('on')) {
            throw new UnsafeInterpolationError(
                `The attribute ${name} is an event handler; values cannot go there. Use a data- attribute and a script.`,
            )
        }
        if (name === 'srcdoc') throw new UnsafeInterpolationError(srcdoc)
        if (item === null || item === undefined || item === false) continue
        if (item === true) {
            output.push(name)
            continue
        }
        const text = attributeText(item)
        const check = urlAttributes.includes(name) ? 'url' : name === 'content' && refreshing ? 'refresh' : null
        output.push(`${name}="${escapeHtml(check === null || passes(check, text) ? text : unsafeUrl)}"`)
    }
    return output.join(' ')
}

function render(strings: readonly string[], values: readonly unknown[]): string {
    const where = places(strings)
    let output = strings[0]!
    /** Where the value of the checked attribute being written starts in `output`. */
    let start = 0
    for (let index = 0; index < values.length; index++) {
        const place = where[index]!
        const value = values[index]
        let next = strings[index + 1]!
        switch (place.kind) {
            case 'text':
                output += textValue(value)
                break
            case 'attribute':
                if (place.before !== null) start = output.length - place.before
                output += escapeHtml(attributeText(value))
                if (place.check !== null && place.after !== null) {
                    // The whole value as the browser reads it: static text and values together.
                    const whole = decodeReferences(output.slice(start) + next.slice(0, place.after))
                    if (!passes(place.check, whole)) {
                        output = output.slice(0, start) + unsafeUrl
                        next = next.slice(place.after)
                    }
                }
                break
            case 'attributes': {
                const written = attributesValue(value, place.refresh)
                output += written
                // Keep the last name from running into what follows: `${a}${b}`, `${a}class="x"`.
                if (written !== '' && !/^[\t\n\f\r />]/.test(next)) output += ' '
                break
            }
            case 'script':
                output += scriptValue(value)
                break
            case 'refused':
                throw new UnsafeInterpolationError(place.reason)
        }
        output += next
    }
    return output
}

/**
 * Builds markup. `null`, `undefined` and `false` render nothing; arrays are joined; `Html` values are inserted as they
 * are; everything else is escaped for where it lands.
 */
export const html: {
    (strings: TemplateStringsArray, ...values: unknown[]): Html
    /** Markup inserted without escaping. The one thing to look for in a security review. */
    raw(markup: string): Html
} = Object.assign((strings: TemplateStringsArray, ...values: unknown[]): Html => new Html(render(strings, values)), {
    raw: (markup: string): Html => new Html(String(markup)),
})
