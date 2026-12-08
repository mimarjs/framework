// Reads the static parts of an `html` template as a browser's parser reads them, to say where each value lands: element
// text, a quoted attribute, a list of attributes, a <script>, or a place that refuses values.
//
// The tokenizer part follows the HTML standard: tags, attributes, comments, and the elements whose content is not
// markup (<script>, <style>, <textarea>, <title> and the like). Inside <svg> and <math> the parser follows other rules:
// those elements hold markup, `<![CDATA[` holds text up to `]]>`, and some HTML tags end the SVG or MathML content.
// So while inside them the reader keeps a stack of the open elements, with the HTML elements inside an integration
// point (<foreignObject>, <desc>, <title>, <mi> and the like), where HTML rules apply again. Where the reader cannot be
// sure how a browser reads what follows, every later value is refused.
import { ScriptLexer } from './javascript.ts'

/** A value in a quoted attribute. */
export interface AttributePlace {
    readonly kind: 'attribute'
    /**
     * How the whole value is checked once it is written: as a URL, as a `;`-separated list of URLs, as a refresh
     * (`5; url=…`), or not at all.
     */
    check: 'url' | 'urls' | 'refresh' | null
    /** For the attribute's first value: how many static characters come between the opening quote and it. */
    readonly before: number | null
    /** For the attribute's last value: how many static characters come between it and the closing quote. */
    after: number | null
}

/** An object of attributes inside a tag. */
export interface AttributesPlace {
    readonly kind: 'attributes'
    /** Inside <meta http-equiv="refresh">: a content attribute is checked as a refresh. */
    refresh: boolean
    /** Inside <animate>, <set> and the like: to, from, by and values are checked as URLs. */
    readonly animation: boolean
}

export type Place = { kind: 'text' } | AttributePlace | AttributesPlace | { kind: 'script' } | { kind: 'refused'; reason: string }

type Mode = 'text' | 'tag' | 'name' | 'afterName' | 'beforeValue' | 'quoted' | 'unquoted' | 'raw' | 'comment' | 'declaration' | 'cdata'

/** An open element inside <svg> or <math>. */
interface Entry {
    /** The tag name in lower case. */
    readonly name: string
    readonly namespace: 'html' | 'svg' | 'math'
    /** An HTML integration point (HTML content goes inside) or a MathML text integration point. */
    readonly point: 'html' | 'text' | null
    /** On an integration point: the HTML elements opened inside it are not followed exactly. */
    inexact: boolean
}

/** Attributes whose value is a URL: the whole value must have a safe scheme. */
export const urlAttributes: readonly string[] = Object.freeze([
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

/** SVG elements that set another attribute over time: their to, from, by and values can be URLs. */
export const animationElements: readonly string[] = Object.freeze(['animate', 'set', 'animatemotion', 'animatetransform'])

/** In HTML, elements whose content is not markup: it ends only at the element's own end tag (<plaintext> never ends). */
const rawElements: readonly string[] = Object.freeze([
    'script',
    'style',
    'textarea',
    'title',
    'xmp',
    'iframe',
    'noembed',
    'noframes',
    'plaintext',
])

/** The attributes whose values decide how the reader reads a tag (its type, encoding, http-equiv, or <font>'s). */
const readAttributes: readonly string[] = Object.freeze(['type', 'encoding', 'http-equiv', 'color', 'face', 'size'])

/** HTML start tags that end SVG and MathML content (and <font> with color, face or size). */
const breakout: readonly string[] = Object.freeze(
    'b big blockquote body br center code dd div dl dt em embed h1 h2 h3 h4 h5 h6 head hr i img li listing menu meta nobr ol p pre ruby s small span strong strike sub sup table tt u ul var'.split(
        ' ',
    ),
)

const voidElements: readonly string[] = Object.freeze(
    'area base basefont bgsound br col embed frame hr image img input keygen link meta param source track wbr'.split(' '),
)

const formatting: readonly string[] = Object.freeze('a b big code em font i nobr s small strike strong tt u'.split(' '))

/** The HTML elements of the standard's "special" category. */
const special: readonly string[] = Object.freeze(
    'address applet area article aside base basefont bgsound blockquote body br button caption center col colgroup dd details dir div dl dt embed fieldset figcaption figure footer form frame frameset h1 h2 h3 h4 h5 h6 head header hgroup hr html iframe img input keygen li link listing main marquee menu meta nav noembed noframes noscript object ol p param plaintext pre script search section select source style summary table tbody td template textarea tfoot th thead title tr track ul wbr xmp'.split(
        ' ',
    ),
)

/** Start tags that close an open <p>. */
const closesParagraph: readonly string[] = Object.freeze(
    'address article aside blockquote center details dialog dir div dl fieldset figcaption figure footer header hgroup main menu nav ol p search section summary ul h1 h2 h3 h4 h5 h6 pre listing li dd dt plaintext hr xmp form'.split(
        ' ',
    ),
)

/** End tags that close their element only when it is in scope. */
const scoped: readonly string[] = Object.freeze(
    'address article aside blockquote button center details dialog dir div dl fieldset figcaption figure footer header hgroup listing main menu nav ol pre search section summary ul li dd dt h1 h2 h3 h4 h5 h6 p applet marquee object'.split(
        ' ',
    ),
)

/** Elements that end the search for an element in scope. */
const scopeBoundaries: readonly string[] = Object.freeze('applet caption html table td th marquee object template'.split(' '))

/**
 * Tags whose effect in HTML content inside <svg> or <math> depends on markup outside the template (an open table, a
 * template element, the insertion mode).
 */
const outsideTags: readonly string[] = Object.freeze(
    'caption col colgroup table tbody td tfoot th thead tr template select frameset'.split(' '),
)

/** HTML's white space. Other spaces, such as U+00A0, are part of names and values. */
function space(character: string | undefined): boolean {
    return character === ' ' || character === '\n' || character === '\t' || character === '\f' || character === '\r'
}

const heading = /^h[1-6]$/

const tagName =
    'A value cannot be a tag name. Write the tag out, or choose between two templates. (A "<" just before a value in text is written &lt;.)'

const foreignScript =
    'A value cannot go inside <script> or <style> within <svg> or <math>: a browser reads character references there and runs or applies the text. Put the value in a data- attribute, or the script or style outside the <svg>.'

export const srcdoc =
    'A value cannot go in srcdoc: its text is a whole page, which escaping cannot make safe. Serve the page at its own URL and use src="…".'

const insideScript = `A value inside <script> is inserted as a complete JSON literal, so it cannot go inside a string, template literal, comment or regular expression. Put it in the code and join it there: "Hello, " + \${…}.`

const noscriptEnd =
    'A value cannot follow a </noscript that does not end the <noscript> element as markup: with scripting on, a browser ends the element there, and reads the rest of the template in another way than html does. Keep </noscript out of attributes, comments and elements such as <style> inside <noscript>.'

/**
 * The named character references that make ASCII characters: all of them, from the HTML standard's table. The checks
 * look only at ASCII (schemes, refresh syntax, types, encodings), so any other reference may stay as it is written.
 */
const references: Readonly<Record<string, string>> = Object.freeze({
    AMP: '&',
    DiacriticalGrave: '`',
    GT: '>',
    Hat: '^',
    LT: '<',
    NewLine: '\n',
    QUOT: '"',
    Tab: '\t',
    UnderBar: '_',
    VerticalLine: '|',
    amp: '&',
    apos: "'",
    ast: '*',
    bsol: '\\',
    colon: ':',
    comma: ',',
    commat: '@',
    dollar: '$',
    equals: '=',
    excl: '!',
    fjlig: 'fj',
    grave: '`',
    gt: '>',
    lbrace: '{',
    lbrack: '[',
    lcub: '{',
    lowbar: '_',
    lpar: '(',
    lsqb: '[',
    lt: '<',
    midast: '*',
    num: '#',
    percnt: '%',
    period: '.',
    plus: '+',
    quest: '?',
    quot: '"',
    rbrace: '}',
    rbrack: ']',
    rcub: '}',
    rpar: ')',
    rsqb: ']',
    semi: ';',
    sol: '/',
    verbar: '|',
    vert: '|',
})

/** Of those, the ones a browser reads without their `;`, in an attribute unless a letter, a digit or `=` follows. */
const legacy: readonly string[] = Object.freeze(['AMP', 'GT', 'LT', 'QUOT', 'amp', 'gt', 'lt', 'quot'])

/** An attribute value as written in markup, with the character references a scheme check needs read. */
export function decodeReferences(text: string): string {
    if (!text.includes('&')) return text
    const pattern = /&#(\d+);?|&#x([\da-f]+);?|&([a-z][a-z\d]*)(;?)/gi
    return text.replace(pattern, (whole, decimal?: string, hex?: string, name?: string, semicolon?: string, at?: number) => {
        if (name !== undefined) {
            if (semicolon === ';') return Object.hasOwn(references, name) ? references[name]! : whole
            const after = text[at! + whole.length]
            return legacy.includes(name) && (after === undefined || !/[a-z\d=]/i.test(after)) ? references[name]! : whole
        }
        const code = decimal === undefined ? Number.parseInt(hex!, 16) : Number.parseInt(decimal, 10)
        // Only ASCII matters to a scheme; anything else stands in as U+FFFD.
        return code > 0 && code < 0x80 ? String.fromCharCode(code) : '\uFFFD'
    })
}

/** `text` from its last `<`, where a tag that a value could complete starts; empty when it has none. */
function tail(text: string): string {
    const at = text.lastIndexOf('<')
    return at === -1 ? '' : text.slice(at)
}

/**
 * Whether `text` holds `tag` (such as `</script`) at `index`, followed by white space, `/` or `>`. At the end of the
 * text it counts unless `followed` is set: the value that comes next could end the name.
 */
function tagAt(text: string, index: number, tag: string, followed = false): boolean {
    if (text.slice(index, index + tag.length).toLowerCase() !== tag) return false
    const next = text[index + tag.length]
    return next === undefined ? !followed : space(next) || next === '/' || next === '>'
}

/** Whether a <script> with this type attribute holds JavaScript or JSON (else it is a data block, which is not run). */
function readsAsScript(type: string | null | undefined): boolean {
    // absent, or holding a value: JavaScript
    if (type === undefined || type === null) return true
    const essence = type.replace(/^[\t\n\f\r ]+|[\t\n\f\r ]+$/g, '').toLowerCase()
    return (
        essence === '' ||
        essence === 'module' ||
        /^(?:(?:application|text)\/(?:x-)?(?:ecmascript|javascript)|text\/javascript1\.[0-5]|text\/(?:jscript|livescript))$/.test(
            essence,
        ) ||
        /^(?:importmap|speculationrules|(?:application|text)\/json|[\w.-]+\/[\w.+-]+\+json)$/.test(essence)
    )
}

/** Follows a template's static parts (and the markup of the values that need it) to say where each value lands. */
export class Reader {
    #mode: Mode = 'text'
    /** The last text read: what comes just before the next value. */
    #last = ''

    // the tag being read
    #tag = ''
    #closing = false
    /** The tag name was the last thing read: a value here would continue it. */
    #named = false
    #attribute = ''
    /** The attribute being read is the first of its name in the tag (the only one that counts). */
    #first = false
    #quote = ''
    /** Where the value of the attribute being read starts in the current text. */
    #valueAt = 0
    /** The last value placed in the attribute being read, until its closing quote. */
    #open: AttributePlace | null = null
    /** A `/` was the last thing read in the tag: `/>` closes an SVG or MathML element. */
    #slash = false
    /** The tag's read attributes by name: the first value of each, null when it holds a value from the template. */
    #values = new Map<string, string | null>()
    /** The tag holds an object of attributes. */
    #objects = false
    /** The tag's content values and attribute objects: checked as a refresh in <meta http-equiv="refresh">. */
    #contents: (AttributePlace | AttributesPlace)[] = []

    // element content
    #raw = ''
    /** Inside <script>: after `<!--`, and after `<!-- … <script>`, where a </script> does not end the element. */
    #escaping: 'none' | 'escaped' | 'double' = 'none'
    /** Inside a <script> of JavaScript or JSON: its lexer, and where its unread text starts in the current text. */
    #lexer: ScriptLexer | null = null
    #from = 0
    /** Inside <![CDATA[: whether a `>` before `]]>` makes the reading doubtful (or refuses the inserted markup). */
    #cdata: 'sure' | 'unsure' | 'inserted' = 'sure'
    /** Inside an HTML <noscript>, read as markup (as a browser with scripting off reads it). */
    #noscript = false
    /** A <select> may be open: browsers differ on whether <svg> and <math> start SVG and MathML content in it. */
    #select = false

    // SVG and MathML
    readonly #stack: Entry[] = []

    /** Why the rest of the template cannot be read with certainty; every later value is refused. */
    #doubt: string | null = null

    // the text being read
    #text = ''
    #index = 0
    /**
     * Reading markup from a value that was checked by `html` in its own template, read from where that started, and
     * lands in another state: it is refused where a browser reads it in another way than it was checked.
     */
    #strict = false
    #refusal: string | null = null

    /**
     * Reads static text; returns why the markup cannot go here when `inserted` markup from a value is read (`strict`:
     * markup checked in another state, see `#strict`).
     */
    read(text: string, inserted = false, strict = false): string | null {
        if (text === '') return null
        this.#last = text
        this.#text = text
        this.#strict = strict
        this.#refusal = null
        this.#from = 0
        // checked markup was read from its start as HTML text: it must not leave raw text or CDATA it lands in
        const within = strict && (this.#mode === 'raw' || this.#mode === 'cdata') ? this.#mode : null
        for (let index = 0; index < text.length; index++) {
            this.#index = index
            const character = text[index]!
            if (this.#noscript && character === '<' && tagAt(text, index, '</noscript') && !this.#endsNoscript()) this.#unsure(noscriptEnd)
            switch (this.#mode) {
                case 'text':
                    index = character === '<' ? this.#markup(text, index) : this.#skip(text, index, '<')
                    break
                case 'comment':
                    if (text.startsWith('-->', index)) {
                        this.#mode = 'text'
                        index += 2
                    } else if (text.startsWith('--!>', index)) {
                        this.#mode = 'text'
                        index += 3
                    } else index = this.#skip(text, index, '-')
                    break
                case 'declaration':
                    if (character === '>') this.#mode = 'text'
                    else index = this.#skip(text, index, '>')
                    break
                case 'cdata':
                    if (text.startsWith(']]>', index)) {
                        this.#mode = 'text'
                        index += 2
                    } else if (character === '>' && this.#cdata !== 'sure') {
                        if (this.#cdata === 'unsure')
                            this.#unsure(
                                'A value cannot follow <![CDATA[ with a > before its ]]> inside <svg> or <math>, after elements that were not closed in order: a browser may read it as a comment that ends at the first >.',
                            )
                        else if (strict)
                            this.#refusal =
                                'Markup with <![CDATA[ … > … ]]> cannot go inside <svg> or <math>: it was checked as HTML, where it ends at the first >, and a browser reads it as SVG or MathML, where it ends at ]]>. Write it in the same template as the <svg>.'
                    }
                    break
                case 'raw':
                    index = this.#rawText(text, index)
                    break
                case 'tag':
                    this.#named = false
                    if (character === '>') this.#mode = this.#complete()
                    else if (character === '/') this.#slash = true
                    else if (!space(character)) {
                        this.#attribute = character.toLowerCase()
                        this.#slash = false
                        this.#mode = 'name'
                    } else this.#slash = false
                    break
                case 'name':
                    if (character === '=' || character === '>' || character === '/' || space(character)) this.#nameRead()
                    if (character === '=') this.#mode = 'beforeValue'
                    else if (character === '>') this.#mode = this.#complete()
                    else if (space(character)) this.#mode = 'afterName'
                    else if (character === '/') {
                        this.#slash = true
                        this.#mode = 'tag'
                    } else index = this.#name(text, index)
                    break
                case 'afterName':
                    if (character === '=') this.#mode = 'beforeValue'
                    else if (character === '>') this.#mode = this.#complete()
                    else if (character === '/') {
                        this.#slash = true
                        this.#mode = 'tag'
                    } else if (!space(character)) {
                        this.#attribute = character.toLowerCase()
                        this.#slash = false
                        this.#mode = 'name'
                    }
                    break
                case 'beforeValue':
                    this.#slash = false
                    if (character === '"' || character === "'") {
                        this.#quote = character
                        this.#valueAt = index + 1
                        this.#open = null
                        this.#mode = 'quoted'
                    } else if (character === '>') this.#mode = this.#complete()
                    else if (!space(character)) {
                        this.#valueAt = index
                        this.#mode = 'unquoted'
                    }
                    break
                case 'quoted':
                    if (character === this.#quote) {
                        if (this.#open !== null) this.#open.after = index
                        else this.#valueRead(text.slice(this.#valueAt, index))
                        this.#open = null
                        this.#mode = 'tag'
                    } else index = this.#skip(text, index, this.#quote)
                    break
                case 'unquoted':
                    if (space(character) || character === '>') {
                        this.#valueRead(text.slice(this.#valueAt, index))
                        this.#mode = character === '>' ? this.#complete() : 'tag'
                    }
                    break
            }
            if (this.#refusal !== null) return this.#refusal
            if (within !== null && this.#mode !== within) {
                return within === 'cdata'
                    ? 'Markup inserted inside <![CDATA[ … ]]> cannot hold ]]>: it was checked as markup of its own, and a browser reads it as text up to there. Write it in the same template.'
                    : `Markup inserted inside <${this.#raw}> cannot hold its end tag: it was checked as markup of its own, and a browser reads it as text up to there. Write it in the same template.`
            }
        }
        if (this.#mode === 'raw' && this.#lexer !== null) this.#lexer.read(text.slice(this.#from))
        if (
            inserted &&
            this.#mode !== 'text' &&
            this.#mode !== 'raw' &&
            this.#mode !== 'cdata' &&
            this.#mode !== 'comment' &&
            this.#mode !== 'declaration'
        ) {
            return 'Markup inserted here cannot end inside a tag: html reads it to know how a browser reads the rest of the template. Close the tag in the same markup.'
        }
        return null
    }

    /**
     * Markup from a value, inserted as it is: read as static text, to know how a browser reads the rest of the template.
     * `checked` says `html` checked its values in its own template, read from the state a reader starts in, and
     * `settled` that the reader ended there too: such markup is not read again where it lands in that state, and is
     * refused where it lands in another one and a browser reads it in another way there. Markup that holds no value
     * (from `html.raw()`) is read where it lands, and not refused. Returns why the markup cannot go here, if so.
     */
    insert(markup: string, settled: boolean, checked: boolean): string | null {
        const start = this.settled()
        if (start && settled) return null
        return this.read(markup, true, checked && !start)
    }

    /**
     * Whether the reader is in the state it starts in: in element text, outside SVG, MathML, <noscript> and <select>,
     * and with no doubt about the rest of the template.
     */
    settled(): boolean {
        return this.#mode === 'text' && this.#stack.length === 0 && !this.#noscript && !this.#select && this.#doubt === null
    }

    /** Where the next value lands. `next` is the static text after it. */
    gap(next: string): Place {
        if (this.#doubt !== null) return { kind: 'refused', reason: this.#doubt }
        const text = this.#last
        switch (this.#mode) {
            case 'text':
                if (/^<\/?$/.test(tail(text))) return { kind: 'refused', reason: tagName }
                if (this.#inForeignScript()) return { kind: 'refused', reason: foreignScript }
                return { kind: 'text' }
            case 'cdata':
                // the section's text is the script's or style's text, as it is written
                if (this.#inForeignScript()) return { kind: 'refused', reason: foreignScript }
                // with the static text next to it, a value (even an empty one) could make a `]]>`
                if (text.endsWith(']') || /^\]?>/.test(next)) {
                    return {
                        kind: 'refused',
                        reason: 'A value inside <![CDATA[ … ]]> cannot be next to "]" or ">": it could end the section.',
                    }
                }
                return { kind: 'text' }
            case 'tag':
            case 'afterName': {
                if (this.#named) return { kind: 'refused', reason: tagName }
                if (/^[\t\n\f\r ]*=/.test(next)) {
                    return {
                        kind: 'refused',
                        reason: 'An object of attributes cannot be followed by "=": what follows would be the value of its last attribute, or of none. Put the attribute in the object.',
                    }
                }
                if (this.#tag === 'annotation-xml') {
                    return {
                        kind: 'refused',
                        reason: 'Inside <annotation-xml>, write the attributes out instead of an object: its encoding decides whether a browser reads the content as HTML or as MathML.',
                    }
                }
                if (this.#tag === 'font' && this.#foreignRules('font')) {
                    return {
                        kind: 'refused',
                        reason: 'Inside <font> within <svg> or <math>, write the attributes out instead of an object: color, face or size there ends the SVG or MathML content.',
                    }
                }
                const place: AttributesPlace = { kind: 'attributes', refresh: false, animation: animationElements.includes(this.#tag) }
                this.#contents.push(place)
                this.#objects = true
                // The object's attributes come next: what follows starts after them.
                this.#mode = 'tag'
                this.#slash = false
                return place
            }
            case 'quoted': {
                const attribute = this.#attribute
                if (this.#noscript) {
                    const end = /^<(?:\/([a-z]*))?$/i.exec(tail(text))
                    if (end !== null && 'noscript'.startsWith((end[1] ?? '').toLowerCase())) {
                        return { kind: 'refused', reason: 'A value inside <noscript> cannot follow "<" or "</": it could end the element.' }
                    }
                }
                if (attribute.startsWith('on')) {
                    return {
                        kind: 'refused',
                        reason: `A value cannot go in the event handler attribute ${attribute}: no escaping makes that safe. Put the value in a data- attribute and read it from a script.`,
                    }
                }
                if (attribute === 'srcdoc') return { kind: 'refused', reason: srcdoc }
                if (attribute === 'encoding' && this.#tag === 'annotation-xml') {
                    return {
                        kind: 'refused',
                        reason: 'A value cannot go in the encoding of <annotation-xml>: it decides whether a browser reads the content as HTML or as MathML. Write the encoding out.',
                    }
                }
                const animation = animationElements.includes(this.#tag)
                const place: AttributePlace = {
                    kind: 'attribute',
                    check: urlAttributes.includes(attribute)
                        ? 'url'
                        : animation && ['to', 'from', 'by'].includes(attribute)
                          ? 'url'
                          : animation && attribute === 'values'
                            ? 'urls'
                            : null,
                    before: this.#open === null ? text.length - this.#valueAt : null,
                    after: null,
                }
                if (attribute === 'content') this.#contents.push(place)
                if (this.#first) this.#values.set(attribute, null)
                this.#open = place
                return place
            }
            case 'name':
                return {
                    kind: 'refused',
                    reason: `A value cannot be part of an attribute name (${this.#attribute}…). Pass an object of attributes instead: <div \${{ [name]: value }}>.`,
                }
            case 'beforeValue':
            case 'unquoted':
                return {
                    kind: 'refused',
                    reason: `The attribute ${this.#attribute} needs quotes around its value: ${this.#attribute}="\${…}".`,
                }
            case 'comment':
                return { kind: 'refused', reason: 'A value cannot go inside an HTML comment.' }
            case 'declaration':
                return { kind: 'refused', reason: 'A value cannot go inside <!…> or <?…>.' }
            case 'raw':
                if (this.#raw === 'script') {
                    if (/["'`]/.test(text.slice(-1)) || /^["'`]/.test(next)) {
                        return {
                            kind: 'refused',
                            reason: `A value inside <script> is inserted as a complete JSON literal, quotes included: remove the quotes around \${…}.`,
                        }
                    }
                    if (text.endsWith('<!-')) return { kind: 'refused', reason: 'A value cannot follow "<!-" inside <script>.' }
                    const lexed = this.#lexer?.place() ?? 'code'
                    if (lexed === 'inside') return { kind: 'refused', reason: insideScript }
                    if (lexed === 'unreadable') {
                        return {
                            kind: 'refused',
                            reason: 'A value inside <script> is inserted as a complete JSON literal, and html cannot read the JavaScript before it as code: a string or regular expression runs past the end of its line. Check the script.',
                        }
                    }
                    return { kind: 'script' }
                }
                if (this.#raw === 'style') {
                    return { kind: 'refused', reason: 'A value cannot go inside <style>. Use a class, or a style="…" attribute.' }
                }
                // the value could complete the element's end tag
                if (/^<(\/[a-zA-Z]*)?$/.test(tail(text))) return { kind: 'refused', reason: tagName }
                return { kind: 'text' }
        }
    }

    /** A value was written at `place`. */
    wrote(place: Place): void {
        if (place.kind === 'script') this.#lexer?.value()
    }

    /** The template ended. Returns the attribute place whose quote is still open, if any: its value runs to the end. */
    finish(): AttributePlace | null {
        const open = this.#mode === 'quoted' ? this.#open : null
        if (
            this.#mode !== 'text' &&
            this.#mode !== 'raw' &&
            this.#mode !== 'comment' &&
            this.#mode !== 'declaration' &&
            this.#mode !== 'cdata'
        )
            this.#refresh()
        return open
    }

    /**
     * The index of the character before the next `stop` after `index`, or before the next `<` inside <noscript>, where
     * a `</noscript` matters in every mode: the characters between change nothing.
     */
    #skip(text: string, index: number, stop: string, other = stop): number {
        const tag = this.#noscript ? '<' : stop
        let at = index + 1
        while (at < text.length) {
            const character = text[at]
            if (character === stop || character === other || character === tag) break
            at++
        }
        return at - 1
    }

    /** Reads an attribute name on from `index`; returns the index of the last character it took. */
    #name(text: string, index: number): number {
        let end = index + 1
        while (end < text.length) {
            const character = text[end]
            if (character === '=' || character === '>' || character === '/' || space(character)) break
            if (character === '<' && this.#noscript) break
            end++
        }
        const name = text.slice(index, end)
        // a character at a time, as a browser lowers each: the same as all at once for printable ASCII
        if (/^[ -~]*$/.test(name)) this.#attribute += name.toLowerCase()
        else for (const unit of name.split('')) this.#attribute += unit.toLowerCase()
        return end - 1
    }

    /** Reads markup at a `<` in text; returns the index of the last character it took. */
    #markup(text: string, index: number): number {
        const next = text[index + 1]
        if (text.startsWith('!--', index + 1)) {
            // `<!-->` and `<!--->` are whole, empty comments
            const empty = /^!---?>/.exec(text.slice(index + 1))
            if (empty === null) this.#mode = 'comment'
            return index + (empty === null ? 3 : empty[0].length)
        }
        if (text.startsWith('![CDATA[', index + 1) && this.#current() !== undefined && this.#current()!.namespace !== 'html') {
            // only inside SVG and MathML; in HTML it is a comment up to `>`
            this.#mode = 'cdata'
            const region = this.#region()
            this.#cdata = region >= 0 && this.#stack[region]!.inexact ? 'unsure' : this.#strict ? 'inserted' : 'sure'
            return index + 8
        }
        if (next === '!' || next === '?') {
            // a doctype, `<![CDATA[` in HTML, `<?…>` and the like: a comment up to `>`
            this.#mode = 'declaration'
            return index
        }
        // a tag: `/` for an end tag, then a letter and the name up to white space, `/` or `>`
        const closing = next === '/'
        const start = closing ? index + 2 : index + 1
        if (/[a-zA-Z]/.test(text[start] ?? '')) {
            let end = start + 1
            while (end < text.length && !space(text[end]) && text[end] !== '/' && text[end] !== '>') end++
            this.#openTag(text.slice(start, end), closing)
            return end - 1
        }
        if (next === '/' && index + 2 < text.length) {
            // `</>` is dropped; `</` followed by anything but a letter is a comment up to `>`
            if (text[index + 2] === '>') return index + 2
            this.#mode = 'declaration'
        }
        return index
    }

    /** Reads the content of a raw text element at `index`; returns the index of the last character it took. */
    #rawText(text: string, index: number): number {
        const character = text[index]!
        if (this.#raw !== 'script') {
            if (this.#raw !== 'plaintext' && character === '<' && tagAt(text, index, `</${this.#raw}`)) {
                this.#openTag(this.#raw, true)
                return index + this.#raw.length + 1
            }
            return this.#skip(text, index, '<')
        }
        if (character === '>') {
            if (this.#escaping !== 'none' && text.slice(Math.max(0, index - 2), index) === '--') this.#escaping = 'none'
        } else if (character !== '<') {
            // nothing changes
        } else if (this.#escaping === 'none' && text.startsWith('<!--', index)) {
            this.#escaping = 'escaped'
            return index + 3
        } else if (this.#escaping !== 'double' && tagAt(text, index, '</script')) {
            this.#lexer?.read(text.slice(this.#from, index))
            this.#lexer = null
            this.#openTag('script', true)
            return index + 7
        } else if (this.#escaping === 'escaped' && tagAt(text, index, '<script', true)) {
            this.#escaping = 'double'
            return index + 7
        } else if (this.#escaping === 'double' && tagAt(text, index, '</script', true)) {
            this.#escaping = 'escaped'
            return index + 8
        }
        return this.#skip(text, index, '<', '>')
    }

    #openTag(name: string, end: boolean): void {
        this.#mode = 'tag'
        this.#tag = name.toLowerCase()
        this.#closing = end
        this.#named = true
        this.#slash = false
        this.#values.clear()
        this.#objects = false
        this.#contents = []
    }

    /**
     * An attribute name was read. A browser keeps the first attribute of each name: after an object of attributes,
     * which may hold the same name, the static value is unknown (null), as a value from a gap is. Only the attributes
     * whose values the reader reads are kept.
     */
    #nameRead(): void {
        const name = this.#attribute
        this.#first = readAttributes.includes(name) && !this.#values.has(name)
        if (this.#first) this.#values.set(name, this.#objects ? null : '')
    }

    /** The static value of the attribute being read. */
    #valueRead(value: string): void {
        if (this.#first && this.#values.get(this.#attribute) !== null) this.#values.set(this.#attribute, decodeReferences(value))
    }

    /** A <meta http-equiv="refresh"> has its content checked; so does one whose http-equiv may come from an object. */
    #refresh(): void {
        if (this.#tag !== 'meta' || this.#closing) return
        const equiv = this.#values.get('http-equiv')
        if (!(equiv === null || equiv?.toLowerCase() === 'refresh' || (equiv === undefined && this.#objects))) return
        for (const place of this.#contents) {
            if (place.kind === 'attribute') place.check = 'refresh'
            else place.refresh = true
        }
    }

    /** The tag is complete (at its `>`): the mode that follows. */
    #complete(): Mode {
        this.#refresh()
        const selfClosing = this.#slash
        this.#slash = false
        if (this.#closing) {
            this.#end(this.#tag)
            if (this.#tag === 'noscript') this.#noscript = false
            if (this.#tag === 'select') this.#select = false
            return 'text'
        }
        return this.#start(this.#tag, selfClosing)
    }

    #current(): Entry | undefined {
        return this.#stack.at(-1)
    }

    /** Whether a <script> or <style> of SVG or MathML is open: its text runs or applies. */
    #inForeignScript(): boolean {
        return this.#stack.some((entry) => entry.namespace !== 'html' && (entry.name === 'script' || entry.name === 'style'))
    }

    #unsure(reason: string): void {
        this.#doubt ??= reason
    }

    /** Whether a `</noscript` here ends the <noscript> element both with scripting on and off. */
    #endsNoscript(): boolean {
        const current = this.#current()
        return this.#mode === 'text' && (current === undefined || (current.namespace === 'html' && current.name === 'noscript'))
    }

    /** Whether a start tag is read by the rules for SVG and MathML content rather than HTML's. */
    #foreignRules(name: string): boolean {
        const current = this.#current()
        if (current === undefined || current.namespace === 'html' || current.point === 'html') return false
        if (current.point === 'text') return name === 'mglyph' || name === 'malignmark'
        return !(current.namespace === 'math' && current.name === 'annotation-xml' && name === 'svg')
    }

    /** The index of the integration point whose HTML content holds the current element; -1 outside one. */
    #region(): number {
        for (let index = this.#stack.length - 1; index >= 0; index--) {
            const entry = this.#stack[index]!
            if (entry.point !== null) return index
            if (entry.namespace !== 'html') return -1
        }
        return -1
    }

    /** The HTML elements opened inside the integration point at or below `index` are no longer followed exactly. */
    #inexact(index: number): void {
        for (let at = index; at >= 0; at--) {
            const entry = this.#stack[at]!
            if (entry.point !== null) {
                entry.inexact = true
                return
            }
        }
    }

    /** Pops the elements from the top down to `index`, which included. */
    #popTo(index: number): void {
        if (this.#stack.slice(index + 1).some((entry) => entry.namespace === 'html' && formatting.includes(entry.name))) {
            // a browser opens them again later
            this.#inexact(index)
        }
        this.#stack.length = index
    }

    #start(name: string, selfClosing: boolean): Mode {
        const stack = this.#stack
        if ((name === 'mglyph' || name === 'malignmark') && stack.length > 0) {
            const region = this.#region()
            if (region >= 0 && stack[region]!.point === 'text' && stack[region]!.inexact)
                this.#unsure(this.#doubtAfter(`<${name}>`, 'after elements that were not closed in order'))
        }
        if (this.#foreignRules(name)) {
            const font = name === 'font' && ['color', 'face', 'size'].some((attribute) => this.#values.has(attribute))
            if (breakout.includes(name) || font) {
                while (stack.length > 0 && stack.at(-1)!.namespace !== 'html' && stack.at(-1)!.point === null) stack.pop()
                return this.#htmlStart(name, selfClosing)
            }
            const namespace = this.#current()!.namespace as 'svg' | 'math'
            if (this.#strict && rawElements.includes(name)) this.#checkInserted(name)
            if (!selfClosing) stack.push({ name, namespace, point: this.#point(name, namespace), inexact: false })
            return 'text'
        }
        return this.#htmlStart(name, selfClosing)
    }

    /** Whether an element in SVG or MathML is an integration point. */
    #point(name: string, namespace: 'svg' | 'math'): Entry['point'] {
        if (namespace === 'svg') return name === 'foreignobject' || name === 'desc' || name === 'title' ? 'html' : null
        if (name === 'mi' || name === 'mo' || name === 'mn' || name === 'ms' || name === 'mtext') return 'text'
        const encoding = this.#values.get('encoding')?.toLowerCase()
        return name === 'annotation-xml' && (encoding === 'text/html' || encoding === 'application/xhtml+xml') ? 'html' : null
    }

    /**
     * Markup from a value holds a tag that is raw text in HTML (where it was checked) but markup in SVG and MathML: it
     * reads the same only when that text holds no other tag. A <script>'s values were written as JavaScript, which a
     * browser does not read as such there (it reads character references in it, as in a value inside an SVG <script>).
     */
    #checkInserted(name: string): void {
        const text = this.#text
        let end = this.#index + 1
        while (end < text.length && !(text[end] === '<' && tagAt(text, end, `</${name}`, true))) end++
        if (name === 'plaintext' || end >= text.length) end = text.length
        const content = text.slice(this.#index + 1, end)
        if (content.includes('<')) {
            this.#refusal = `Markup with <${name}> holding other tags cannot go inside <svg> or <math>: it was checked as HTML, and a browser reads it as SVG or MathML. Write it in the same template as the <svg>.`
        } else if (name === 'script' && /[^\t\n\f\r ]/.test(content)) {
            this.#refusal =
                'Markup with a <script> holding code cannot go inside <svg> or <math>: it was checked as HTML, and a browser reads character references in it there. Put the script outside the <svg>.'
        }
    }

    /** A start tag read by HTML's rules. */
    #htmlStart(name: string, selfClosing: boolean): Mode {
        if (name === 'svg' || name === 'math') {
            if (this.#select) this.#foreignInSelect(name)
            if (!selfClosing) this.#stack.push({ name, namespace: name, point: null, inexact: false })
            return 'text'
        }
        if (name === 'select') this.#select = true
        if (this.#stack.length > 0) this.#regionStart(name)
        if (name === 'noscript') {
            this.#noscript = true
            return 'text'
        }
        if (!rawElements.includes(name)) return 'text'
        this.#raw = name
        this.#escaping = 'none'
        if (name === 'script') {
            this.#lexer = readsAsScript(this.#objects ? (this.#values.get('type') ?? null) : this.#values.get('type'))
                ? new ScriptLexer()
                : null
            this.#from = this.#index + 1
        }
        return 'raw'
    }

    /**
     * <svg> or <math> inside a <select>: a browser that reads the <select>'s content by the rules for it drops the tag,
     * and one that reads it as other content starts SVG or MathML content.
     */
    #foreignInSelect(name: string): void {
        const content = name === 'svg' ? 'SVG' : 'MathML'
        if (this.#strict) {
            this.#refusal = `Markup with <${name}> cannot go inside <select>: browsers differ on whether it starts ${content} content there. Put the <${name}> outside the <select>.`
        } else {
            this.#unsure(
                `A value cannot follow <${name}> inside <select>: browsers differ on whether it starts ${content} content there, and read the rest of the template in different ways. Put the <${name}> outside the <select>.`,
            )
        }
    }

    /** An HTML start tag inside an integration point: the HTML elements it opens and closes there. */
    #regionStart(name: string): void {
        const stack = this.#stack
        if (outsideTags.includes(name)) {
            this.#unsure(this.#doubtAfter(`<${name}>`, 'where a browser reads it by markup outside the template'))
            return
        }
        if (name === 'html' || name === 'body' || name === 'head' || name === 'frame') return
        const region = this.#region()
        const top = () => stack.at(-1)!
        const open = (names: readonly string[]) => stack.slice(region + 1).some((entry) => names.includes(entry.name))
        if (name === 'li' || name === 'dd' || name === 'dt') {
            const names = name === 'li' ? ['li'] : ['dd', 'dt']
            for (let index = stack.length - 1; index > region; index--) {
                const entry = stack[index]!
                if (names.includes(entry.name)) {
                    this.#popTo(index)
                    break
                }
                if (special.includes(entry.name) && !['address', 'div', 'p'].includes(entry.name)) break
            }
        }
        if (closesParagraph.includes(name)) this.#closeParagraph(region)
        if (heading.test(name) && stack.length > region + 1 && heading.test(top().name)) stack.pop()
        if (['a', 'nobr', 'button', 'form'].includes(name) && (name === 'form' || open([name]))) this.#inexact(region)
        if (['rb', 'rp', 'rt', 'rtc'].includes(name) && open(['ruby'])) this.#inexact(region)
        if ((name === 'option' || name === 'optgroup') && stack.length > region + 1 && top().name === 'option') stack.pop()
        if (voidElements.includes(name)) return
        stack.push({ name, namespace: 'html', point: null, inexact: false })
    }

    /** Closes a <p> open in button scope inside the integration point at `region`. */
    #closeParagraph(region: number): void {
        for (let index = this.#stack.length - 1; index > region; index--) {
            const entry = this.#stack[index]!
            if (entry.name === 'p') {
                this.#popTo(index)
                return
            }
            if (scopeBoundaries.includes(entry.name) || entry.name === 'button') return
        }
    }

    /** An end tag. */
    #end(name: string): void {
        const current = this.#current()
        // outside SVG and MathML the HTML elements are not followed
        if (current === undefined) return
        const region = this.#region()
        if (region >= 0 && this.#stack[region]!.inexact) {
            // the current node is the integration point or an HTML element inside it, and html cannot tell which:
            // an end tag that would close the integration point or what holds it in one reading and not the other
            if (outsideTags.includes(name) || this.#closedFrom(region).has(name)) {
                this.#unsure(this.#doubtAfter(`</${name}>`, 'after elements that were not closed in order'))
                return
            }
            if (current.namespace === 'html') this.#htmlEnd(name)
            return
        }
        if (current.namespace === 'html') this.#htmlEnd(name)
        else this.#foreignEnd(name)
    }

    /** The names of the elements an end tag closes from the integration point at `index` by SVG and MathML's rules. */
    #closedFrom(index: number): Set<string> {
        const names = new Set<string>()
        for (let at = index; at >= 0 && this.#stack[at]!.namespace !== 'html'; at--) names.add(this.#stack[at]!.name)
        return names
    }

    /** An end tag read by the rules for SVG and MathML content. */
    #foreignEnd(name: string): void {
        const stack = this.#stack
        if (name === 'p' || name === 'br') {
            // like the HTML start tags that end SVG and MathML content
            while (stack.length > 0 && stack.at(-1)!.namespace !== 'html' && stack.at(-1)!.point === null) stack.pop()
            if (name === 'p' && stack.length > 0) this.#htmlEnd(name)
            return
        }
        let blocked = false
        for (let index = stack.length - 1; index >= 0; index--) {
            const entry = stack[index]!
            if (entry.namespace === 'html') {
                // HTML's rules, from the current element: an integration point on the way ends them
                if (blocked) return
                const region = this.#pointBelow(index)
                if (region >= 0 && stack[region]!.inexact) {
                    this.#unsure(this.#doubtAfter(`</${name}>`, 'after elements that were not closed in order'))
                    return
                }
                this.#htmlEnd(name)
                return
            }
            if (entry.point !== null && entry.inexact && index < stack.length - 1) {
                // a browser may have opened HTML elements again in the point's content, below the ones above it: the
                // end tag stops at them
                this.#unsure(this.#doubtAfter(`</${name}>`, 'after elements that were not closed in order'))
                return
            }
            if (entry.name === name) {
                stack.length = index
                return
            }
            if (entry.point !== null) blocked = true
        }
        // what holds the <svg> or <math> is outside the template
        if (blocked) {
            if (outsideTags.includes(name))
                this.#unsure(this.#doubtAfter(`</${name}>`, 'where a browser reads it by markup outside the template'))
            return
        }
        this.#unsure(
            `A value cannot follow </${name}> inside <${stack[0]!.name}>: it has no start tag there, and a browser may read the rest of the template in another way than html does. Close each element inside <svg> or <math> with its own end tag.`,
        )
    }

    /** An end tag read by HTML's rules inside SVG or MathML content: it closes an HTML element inside an integration point. */
    #htmlEnd(name: string): void {
        const stack = this.#stack
        if (outsideTags.includes(name)) {
            this.#unsure(this.#doubtAfter(`</${name}>`, 'where a browser reads it by markup outside the template'))
            return
        }
        if (name === 'br' || name === 'body' || name === 'html') return
        if (name === 'form') {
            const index = stack.findLastIndex((entry) => entry.namespace === 'html' && entry.name === 'form')
            if (index > this.#lastPoint()) {
                this.#inexact(index)
                stack.splice(index, 1)
            }
            return
        }
        const rule = formatting.includes(name) ? 'formatting' : scoped.includes(name) ? 'scoped' : 'other'
        for (let index = stack.length - 1; index >= 0; index--) {
            const entry = stack[index]!
            if (entry.namespace !== 'html') {
                // an integration point ends the search; other SVG and MathML elements are passed
                if (entry.point !== null) return
                continue
            }
            if (heading.test(name) ? heading.test(entry.name) : entry.name === name) {
                if (
                    rule === 'formatting' &&
                    stack.slice(index + 1).some((above) => above.namespace === 'html' && special.includes(above.name))
                ) {
                    this.#inexact(index)
                }
                this.#popTo(index)
                return
            }
            const boundary =
                rule === 'other'
                    ? special.includes(entry.name)
                    : scopeBoundaries.includes(entry.name) ||
                      (name === 'p' && entry.name === 'button') ||
                      (name === 'li' && (entry.name === 'ol' || entry.name === 'ul'))
            if (boundary) return
        }
    }

    /** The index of the integration point below `index`; -1 when there is none. */
    #pointBelow(index: number): number {
        for (let at = index - 1; at >= 0; at--) if (this.#stack[at]!.point !== null) return at
        return -1
    }

    /** The index of the topmost integration point; -1 when there is none. */
    #lastPoint(): number {
        return this.#stack.findLastIndex((entry) => entry.point !== null)
    }

    #doubtAfter(tag: string, why: string): string {
        return `A value cannot follow ${tag} inside <svg> or <math> ${why}: a browser may read the rest of the template in another way than html does. Close each element inside <svg> or <math> with its own end tag, and keep tables and templates out of them.`
    }
}
