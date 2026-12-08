// The `html` tagged template. Each interpolated value is escaped for the place it lands in: element text, a quoted
// attribute (the whole value of href, src, action and the like is checked as a URL), a <script> (inserted as JSON, in
// code only), or an attribute list (an object of attributes). Places where no escaping is safe (tag names, event handler
// attributes, srcdoc, unquoted attributes, comments, <style>, a JavaScript string) refuse values with an error that says
// what to do instead. `html.raw()` is the only way around the escaping.
//
// To know where each value lands, the static parts are read as a browser's parser reads them (reader.ts).
import { MimarError } from '../errors/index.ts'
import { escapeHtml } from '../str/index.ts'
import { type AttributePlace, type AttributesPlace, decodeReferences, Reader, srcdoc, urlAttributes } from './reader.ts'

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

/** Passed by `render` alone: markup made in another way, such as by `new` on `Rendered`, is read as `html.raw()` markup. */
const made: unique symbol = Symbol('made')

/** Markup made by `html` from a template, which knows whether its reader ended in the state it started in. */
class Rendered extends Html {
    /** Made by `render`: its values were checked in its own template. */
    readonly #made: boolean
    readonly #settled: boolean

    constructor(text: string, settled: boolean, token?: symbol) {
        super(text)
        this.#made = token === made
        this.#settled = this.#made && settled
    }

    /**
     * Reads a value's markup where it lands, a piece at a time: `text` is how it is written. Markup made by `html` is
     * read as markup whose values were checked; text and markup from `html.raw()` hold no value.
     */
    static insert(reader: Reader, value: unknown, text: string): string | null {
        if (isHtml(value) && #made in value) return reader.insert(text, value.#settled, value.#made)
        return reader.insert(text, !isHtml(value), false)
    }
}

/** Thrown for a value interpolated where it cannot be made safe. */
export class UnsafeInterpolationError extends MimarError {
    constructor(message: string) {
        super('E_UNSAFE_INTERPOLATION', message)
    }
}

const unsafeUrl = 'about:invalid#unsafe'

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
function passes(check: 'url' | 'urls' | 'refresh', value: string): boolean {
    if (check === 'urls') return value.split(';').every(hasSafeScheme)
    const url = check === 'url' ? value : refreshUrl(value)
    return url === null || hasSafeScheme(url)
}

/**
 * A value as a JavaScript literal that cannot end the <script> element it is in. Quotes, backticks, `$` and `/` are
 * escaped too, so that a value that lands in a string, template literal or regular expression all the same cannot end it.
 */
function scriptValue(value: unknown): string {
    if (isHtml(value))
        throw new UnsafeInterpolationError('Markup cannot go inside <script>. Interpolate the data itself; it is inserted as JSON.')
    return (JSON.stringify(value) ?? 'null')
        .replace(/</g, '\\u003c')
        .replace(/>/g, '\\u003e')
        .replace(/&/g, '\\u0026')
        .replace(/'/g, '\\u0027')
        .replace(/`/g, '\\u0060')
        .replace(/\$/g, '\\u0024')
        .replace(/\//g, '\\/')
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

/**
 * An object of attributes: `true` writes the bare name, `false`, null and undefined leave it out. Returns the markup,
 * and where in it each value of `content` is when it is not checked yet: the rest of the tag can make it a refresh.
 * Keys that differ in case name the same attribute, and a browser reads the first, so every one is checked.
 */
function attributesValue(value: unknown, place: AttributesPlace): { markup: string; contents: [number, number][] } {
    if (value === null || value === undefined || value === false) return { markup: '', contents: [] }
    if (isHtml(value)) return { markup: value.toString(), contents: [] }
    if (typeof value !== 'object' || Array.isArray(value)) {
        throw new UnsafeInterpolationError(
            'Inside a tag, interpolate an object of attributes: <input ${{ name: "email", required: true }}>.',
        )
    }
    const entries = Object.entries(value)
    const equiv = entries.find(([key]) => key.toLowerCase() === 'http-equiv')
    const refreshing = place.refresh || (equiv !== undefined && attributeText(equiv[1]).toLowerCase() === 'refresh')
    const output: string[] = []
    const contents: [number, number][] = []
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
        const check = urlAttributes.includes(name)
            ? 'url'
            : place.animation && ['to', 'from', 'by'].includes(name)
              ? 'url'
              : place.animation && name === 'values'
                ? 'urls'
                : name === 'content' && refreshing
                  ? 'refresh'
                  : null
        const escaped = escapeHtml(check === null || passes(check, text) ? text : unsafeUrl)
        if (name === 'content' && check === null) {
            const at = output.join(' ').length + (output.length > 0 ? 1 : 0) + 'content="'.length
            contents.push([at, at + escaped.length])
        }
        output.push(`${name}="${escaped}"`)
    }
    return { markup: output.join(' '), contents }
}

/** Whether a value is markup, or a list holding markup: it is inserted as it is. */
function holdsHtml(value: unknown): boolean {
    return isHtml(value) || (Array.isArray(value) && value.some(holdsHtml))
}

/**
 * A value that holds markup, in element text: each piece is read where it lands, to know how a browser reads the rest
 * of the template. Throws if a piece cannot go there.
 */
function insertValue(reader: Reader, value: unknown): string {
    if (Array.isArray(value)) return value.map((item) => insertValue(reader, item)).join('')
    const text = textValue(value)
    const refusal = Rendered.insert(reader, value, text)
    if (refusal !== null) throw new UnsafeInterpolationError(refusal)
    return text
}

function render(strings: readonly string[], values: readonly unknown[]): Html {
    if (values.length === 0) return new Html(strings[0]!)
    const reader = new Reader()
    let output = strings[0]!
    reader.read(output)
    /**
     * The attribute values to check once the template is read: where each is in `output`, and the place that says how
     * (an attribute's last value, or an object of attributes whose content may be a refresh).
     */
    const written: { start: number; end: number; place: AttributePlace | AttributesPlace }[] = []
    /** Where the value of the attribute being written starts in `output`. */
    let start = 0
    for (let index = 0; index < values.length; index++) {
        const next = strings[index + 1]!
        const place = reader.gap(next)
        const value = values[index]
        switch (place.kind) {
            case 'text': {
                output += holdsHtml(value) ? insertValue(reader, value) : textValue(value)
                break
            }
            case 'attribute':
                if (place.before !== null) start = output.length - place.before
                output += escapeHtml(attributeText(value))
                break
            case 'attributes': {
                const { markup, contents } = attributesValue(value, place)
                for (const [from, to] of contents) written.push({ start: output.length + from, end: output.length + to, place })
                output += markup
                // Keep the last name from running into what follows: `${a}${b}`, `${a}class="x"`.
                if (markup !== '' && !/^[\t\n\f\r />]/.test(next)) output += ' '
                break
            }
            case 'script':
                output += scriptValue(value)
                break
            case 'refused':
                throw new UnsafeInterpolationError(place.reason)
        }
        reader.wrote(place)
        const at = output.length
        reader.read(next)
        if (place.kind === 'attribute' && place.after !== null) written.push({ start, end: at + place.after, place })
        output += next
    }
    const open = reader.finish()
    if (open !== null) written.push({ start, end: output.length, place: open })
    // The whole value of each checked attribute as the browser reads it, static text and values together. The checks
    // come last: a <meta>'s http-equiv can follow its content.
    for (const { start, end, place } of written.reverse()) {
        const check = place.kind === 'attribute' ? place.check : place.refresh ? 'refresh' : null
        if (check !== null && !passes(check, decodeReferences(output.slice(start, end)))) {
            output = output.slice(0, start) + unsafeUrl + output.slice(end)
        }
    }
    return new Rendered(output, reader.settled(), made)
}

/**
 * Builds markup. `null`, `undefined` and `false` render nothing; arrays are joined; `Html` values are inserted as they
 * are; everything else is escaped for where it lands.
 */
export const html: {
    (strings: TemplateStringsArray, ...values: unknown[]): Html
    /** Markup inserted without escaping. The one thing to look for in a security review. */
    raw(markup: string): Html
} = Object.assign((strings: TemplateStringsArray, ...values: unknown[]): Html => render(strings, values), {
    raw: (markup: string): Html => new Html(String(markup)),
})
