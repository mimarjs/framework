// The `html` tagged template. Each interpolated value is escaped for the place it lands in: element text, a quoted
// attribute (URLs in href/src/action are checked), a <script> (inserted as JSON), or an attribute list (an object of
// attributes). Places where no escaping is safe (event handler attributes, unquoted attributes, comments, <style>)
// refuse values with an error that says what to do instead. `html.raw()` is the only way around the escaping.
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

type Place =
    | { kind: 'text' }
    | { kind: 'attribute'; name: string; first: boolean }
    | { kind: 'attributes' }
    | { kind: 'script' }
    | { kind: 'refused'; reason: string }

type Mode = 'text' | 'tag' | 'name' | 'afterName' | 'beforeValue' | 'quoted' | 'unquoted' | 'raw' | 'comment'

/** Attributes whose value is a URL: a value that starts the attribute must have a safe scheme. */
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

/** Elements whose content is not markup: interpolating inside them needs their own rules. */
const rawElements: readonly string[] = Object.freeze(['script', 'style', 'textarea', 'title'])

/** Walks the static parts of a template and says, for each gap, where the value lands. */
function places(strings: readonly string[]): Place[] {
    const result: Place[] = []
    let mode: Mode = 'text'
    let tag = ''
    let closing = false
    let attribute = ''
    let quote = ''
    let valueStarted = false
    let raw = ''

    /** The mode after a tag's `>`: the raw content of script, style, textarea and title, or text. */
    const afterTag = (): Mode => {
        if (!closing && rawElements.includes(tag)) {
            raw = tag
            return 'raw'
        }
        return 'text'
    }

    for (let part = 0; part < strings.length; part++) {
        const text = strings[part]!
        for (let index = 0; index < text.length; index++) {
            const character = text[index]!
            switch (mode) {
                case 'text':
                    if (character === '<') {
                        if (text.startsWith('!--', index + 1)) {
                            mode = 'comment'
                            index += 3
                        } else {
                            const match = /^(\/?)([a-zA-Z][\w:-]*)/.exec(text.slice(index + 1))
                            if (match) {
                                closing = match[1] === '/'
                                tag = match[2]!.toLowerCase()
                                mode = 'tag'
                                index += match[0].length
                            }
                        }
                    }
                    break
                case 'comment':
                    if (text.startsWith('-->', index)) {
                        mode = 'text'
                        index += 2
                    }
                    break
                case 'raw':
                    if (character === '<' && text.slice(index + 1, index + 2 + raw.length).toLowerCase() === `/${raw}`) {
                        closing = true
                        tag = raw
                        mode = 'tag'
                        index += raw.length + 1
                    }
                    break
                case 'tag':
                    if (character === '>') mode = afterTag()
                    else if (/[^\s/="'<>]/.test(character)) {
                        attribute = character.toLowerCase()
                        mode = 'name'
                    }
                    break
                case 'name':
                    if (character === '=') mode = 'beforeValue'
                    else if (character === '>') mode = afterTag()
                    else if (/\s/.test(character)) mode = 'afterName'
                    else if (character === '/') mode = 'tag'
                    else attribute += character.toLowerCase()
                    break
                case 'afterName':
                    if (character === '=') mode = 'beforeValue'
                    else if (character === '>') mode = afterTag()
                    else if (/[^\s/]/.test(character)) {
                        attribute = character.toLowerCase()
                        mode = 'name'
                    }
                    break
                case 'beforeValue':
                    if (character === '"' || character === "'") {
                        quote = character
                        valueStarted = false
                        mode = 'quoted'
                    } else if (character === '>') mode = afterTag()
                    else if (!/\s/.test(character)) mode = 'unquoted'
                    break
                case 'quoted':
                    if (character === quote) mode = 'tag'
                    else valueStarted = true
                    break
                case 'unquoted':
                    if (/\s/.test(character)) mode = 'tag'
                    else if (character === '>') mode = afterTag()
                    break
            }
        }
        if (part === strings.length - 1) break
        switch (mode) {
            case 'text':
                result.push({ kind: 'text' })
                break
            case 'tag':
            case 'afterName':
                result.push({ kind: 'attributes' })
                break
            case 'quoted':
                result.push(
                    attribute.startsWith('on')
                        ? {
                              kind: 'refused',
                              reason: `A value cannot go in the event handler attribute ${attribute}: no escaping makes that safe. Put the value in a data- attribute and read it from a script.`,
                          }
                        : { kind: 'attribute', name: attribute, first: !valueStarted },
                )
                valueStarted = true
                break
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
            case 'raw':
                result.push(
                    raw === 'script'
                        ? { kind: 'script' }
                        : raw === 'style'
                          ? { kind: 'refused', reason: 'A value cannot go inside <style>. Use a class, or a style="…" attribute.' }
                          : { kind: 'text' },
                )
                break
        }
    }
    return result
}

/**
 * A URL attribute's value with a scheme other than http, https, mailto, tel or cid becomes `about:invalid#unsafe`.
 * `cid:` names a part of the same mail message (an inline image); a browser resolves it to nothing.
 */
export function safeUrl(value: string): string {
    // Browsers ignore control characters and spaces inside a scheme (`java\tscript:`), so the check does too.
    const compact = [...value].filter((character) => character > ' ' && character !== '\u007f').join('')
    const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(compact)
    if (scheme === null || ['http', 'https', 'mailto', 'tel', 'cid'].includes(scheme[1]!.toLowerCase())) return value
    return 'about:invalid#unsafe'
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

function attributeValue(value: unknown, name: string, first: boolean): string {
    if (value === null || value === undefined || value === false) return ''
    const text = Array.isArray(value) ? value.map(String).join(' ') : String(value)
    return escapeHtml(first && urlAttributes.includes(name) ? safeUrl(text) : text)
}

/** An object of attributes: `true` writes the bare name, `false`, null and undefined leave it out. */
function attributesValue(value: unknown): string {
    if (value === null || value === undefined || value === false) return ''
    if (isHtml(value)) return value.toString()
    if (typeof value !== 'object' || Array.isArray(value)) {
        throw new UnsafeInterpolationError(
            'Inside a tag, interpolate an object of attributes: <input ${{ name: "email", required: true }}>.',
        )
    }
    const output: string[] = []
    for (const [key, item] of Object.entries(value)) {
        const name = key.toLowerCase()
        if (!/^[a-z_:][\w:.-]*$/.test(name)) throw new UnsafeInterpolationError(`"${key.slice(0, 40)}" is not an attribute name.`)
        if (name.startsWith('on')) {
            throw new UnsafeInterpolationError(
                `The attribute ${name} is an event handler; values cannot go there. Use a data- attribute and a script.`,
            )
        }
        if (item === null || item === undefined || item === false) continue
        output.push(item === true ? name : `${name}="${attributeValue(item, name, true)}"`)
    }
    return output.join(' ')
}

function render(strings: readonly string[], values: readonly unknown[]): string {
    const where = places(strings)
    let output = strings[0]!
    for (let index = 0; index < values.length; index++) {
        const place = where[index]!
        const value = values[index]
        switch (place.kind) {
            case 'text':
                output += textValue(value)
                break
            case 'attribute':
                output += attributeValue(value, place.name, place.first)
                break
            case 'attributes':
                output += attributesValue(value)
                break
            case 'script':
                output += scriptValue(value)
                break
            case 'refused':
                throw new UnsafeInterpolationError(place.reason)
        }
        output += strings[index + 1]!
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
