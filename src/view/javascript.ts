// Reads the static text of a <script> as a JavaScript tokenizer does, far enough to tell whether a point in it is in
// code or inside a string, a template literal's text, a comment or a regular expression. A `/` after `}`, `yield`,
// `await` or `of` can divide or start a regular expression, and `<!--` is a comment only in a classic script: there
// every reading is followed, and a point is in code only when it is in code in all of them.

type Context = 'code' | 'single' | 'double' | 'template' | 'line' | 'block' | 'regex' | 'class'

interface State {
    context: Context
    /** In code: what a `/` here starts. */
    slash: 'regex' | 'divide' | 'both'
    /**
     * What is open, innermost last: `{` a brace, `$` a template literal's `${`, `(` parentheses, `k` the parentheses
     * after if, for, while or with (a regular expression can follow them), `m` parentheses after `await`.
     */
    nesting: string
    /** The identifier, keyword or number being read. */
    word: string
    /** The word just before this token, when nothing came between them. */
    previous: string
    /** After a `.`: a keyword here is a property name. */
    member: boolean
    /** Nothing but white space and comments since the start of the line (`-->` there starts a comment). */
    lineStart: boolean
    /** After a backslash in a string, template literal or regular expression. */
    escape: boolean
    /** A line ended inside the block comment being read. */
    newline: boolean
    /** Characters this reading already took with the one before (the `/` of `//`, the `!--` of `<!--`). */
    skip: number
}

/**
 * Words after which a `/` starts a regular expression. `default` is one: it is a reserved word, so only
 * `export default` puts a `/` right after it (in a switch, a `:` follows it).
 */
const beforeRegex: readonly string[] = Object.freeze([
    'default',
    'return',
    'typeof',
    'instanceof',
    'in',
    'new',
    'delete',
    'void',
    'throw',
    'case',
    'do',
    'else',
    'extends',
])

/** Words that are keywords in some code and names in other code. */
const either: readonly string[] = Object.freeze(['yield', 'await', 'of'])

const lineTerminator = /[\n\r\u2028\u2029]/
const whiteSpace = /\s/

/** Part of an identifier, keyword or number. JavaScript has no punctuator outside ASCII. */
function wordCharacter(character: string): boolean {
    return /[\w$\\#]/.test(character) || (character >= '\u0080' && !whiteSpace.test(character))
}

/** The most readings followed at once; past it, the text counts as unreadable. */
const maximum = 64

function key(state: State): string {
    return [
        state.context,
        state.slash,
        state.nesting,
        state.word,
        state.previous,
        state.member,
        state.lineStart,
        state.escape,
        state.newline,
        state.skip,
    ].join('\u0000')
}

/** Ends the word being read: what a `/` after it starts depends on it. */
function endWord(state: State): void {
    if (state.word === '') return
    const word = state.member ? '' : state.word
    state.slash = beforeRegex.includes(word) ? 'regex' : either.includes(word) ? 'both' : 'divide'
    state.previous = word
    state.member = false
    state.word = ''
}

/** A punctuator was read: no word comes just before what follows. */
function token(state: State, slash: State['slash']): void {
    state.slash = slash
    state.previous = ''
    state.member = false
    state.lineStart = false
}

/** The JavaScript lexer of one <script> element's text. */
export class ScriptLexer {
    #states: State[] = [
        {
            context: 'code',
            slash: 'regex',
            nesting: '',
            word: '',
            previous: '',
            member: false,
            lineStart: true,
            escape: false,
            newline: false,
            skip: 0,
        },
    ]
    #start = true
    #unreadable = false

    /** Reads static text of the script. */
    read(text: string): void {
        if (this.#unreadable) return
        for (let index = 0; index < text.length && this.#states.length > 0; index++) {
            const next: State[] = []
            const seen = new Set<string>()
            const add = (state: State) => {
                const name = key(state)
                if (seen.has(name)) return
                seen.add(name)
                next.push(state)
            }
            for (const state of this.#states) {
                if (state.skip > 0) add({ ...state, skip: state.skip - 1 })
                else for (const [fork, advance] of this.#step(state, text, index)) add({ ...fork, skip: advance })
            }
            this.#start = false
            if (next.length > maximum) {
                this.#unreadable = true
                return
            }
            this.#states = next
        }
    }

    /**
     * Where a value lands: `code`, inside something (a string, template literal, comment or regular expression), or
     * `unreadable` when no reading of the text before it is JavaScript.
     */
    place(): 'code' | 'inside' | 'unreadable' {
        if (this.#unreadable || this.#states.length === 0) return 'unreadable'
        for (const state of this.#states) endWord(state)
        return this.#states.every((state) => state.context === 'code') ? 'code' : 'inside'
    }

    /** A value was written at the current point: it is a complete expression. */
    value(): void {
        for (const state of this.#states) {
            token(state, 'divide')
            state.skip = 0
        }
        this.#start = false
    }

    /**
     * One character in one reading. Returns the readings that follow, each with how many more characters it took. A
     * reading that cannot be JavaScript (a string or regular expression running past the end of its line) ends.
     */
    #step(state: State, text: string, index: number): [State, number][] {
        const character = text[index]!
        const after = text[index + 1]
        const copy = (): State => ({ ...state })
        switch (state.context) {
            case 'single':
            case 'double':
            case 'template': {
                const quote = state.context === 'single' ? "'" : state.context === 'double' ? '"' : '`'
                const next = copy()
                if (state.escape) {
                    next.escape = false
                    // a line continuation: the backslash takes the whole line break
                    return [[next, character === '\r' && after === '\n' ? 1 : 0]]
                }
                if (character === '\\') next.escape = true
                else if (character === quote) {
                    next.context = 'code'
                    token(next, 'divide')
                } else if (quote !== '`' && (character === '\n' || character === '\r')) return []
                else if (quote === '`' && character === '$' && after === '{') {
                    next.context = 'code'
                    next.nesting += '$'
                    token(next, 'regex')
                    return [[next, 1]]
                }
                return [[next, 0]]
            }
            case 'line': {
                if (!lineTerminator.test(character)) return [[state, 0]]
                const next = copy()
                next.context = 'code'
                next.lineStart = true
                return [[next, 0]]
            }
            case 'block': {
                const next = copy()
                if (character === '*' && after === '/') {
                    next.context = 'code'
                    if (state.newline) next.lineStart = true
                    next.newline = false
                    return [[next, 1]]
                }
                if (lineTerminator.test(character)) next.newline = true
                return [[next, 0]]
            }
            case 'regex':
            case 'class': {
                if (lineTerminator.test(character)) return []
                const next = copy()
                if (state.escape) next.escape = false
                else if (character === '\\') next.escape = true
                else if (state.context === 'class') {
                    if (character === ']') next.context = 'regex'
                } else if (character === '[') next.context = 'class'
                else if (character === '/') {
                    next.context = 'code'
                    // the flags are read as a word, after which a `/` divides
                    token(next, 'divide')
                }
                return [[next, 0]]
            }
            case 'code':
                return this.#code(state, text, index)
        }
    }

    #code(state: State, text: string, index: number): [State, number][] {
        const character = text[index]!
        const after = text[index + 1]
        const next: State = { ...state }
        if (character === '.' && /^\d+$/.test(state.word)) {
            next.word += character
            return [[next, 0]]
        }
        if (wordCharacter(character) && !(character === '#' && this.#start && after === '!')) {
            next.word += character
            next.lineStart = false
            return [[next, 0]]
        }
        endWord(next)
        if (whiteSpace.test(character)) {
            if (lineTerminator.test(character)) next.lineStart = true
            return [[next, 0]]
        }
        switch (character) {
            case '"':
            case "'":
            case '`':
                next.context = character === '"' ? 'double' : character === "'" ? 'single' : 'template'
                next.lineStart = false
                return [[next, 0]]
            case '#':
                // `#!` at the very start: a comment to the end of the line
                next.context = 'line'
                return [[next, 1]]
            case '/': {
                if (after === '/' || after === '*') {
                    next.context = after === '/' ? 'line' : 'block'
                    next.newline = false
                    return [[next, 1]]
                }
                const regex = (): State => ({ ...next, context: 'regex', escape: false, lineStart: false, previous: '', member: false })
                const divide = (): State => {
                    const divided = { ...next }
                    token(divided, 'regex')
                    return divided
                }
                if (next.slash === 'regex') return [[regex(), 0]]
                if (next.slash === 'divide') return [[divide(), 0]]
                return [
                    [regex(), 0],
                    [divide(), 0],
                ]
            }
            case '{':
                next.nesting += '{'
                token(next, 'regex')
                return [[next, 0]]
            case '}': {
                const open = next.nesting.at(-1)
                next.nesting = next.nesting.slice(0, -1)
                if (open === '$') {
                    next.context = 'template'
                    next.escape = false
                    next.lineStart = false
                    return [[next, 0]]
                }
                token(next, 'both')
                return [[next, 0]]
            }
            case '(': {
                const kind = ['if', 'for', 'while', 'with'].includes(next.previous) ? 'k' : next.previous === 'await' ? 'm' : '('
                next.nesting += kind
                token(next, 'regex')
                return [[next, 0]]
            }
            case ')': {
                const open = next.nesting.at(-1)
                if (open !== undefined && open !== '{' && open !== '$') next.nesting = next.nesting.slice(0, -1)
                token(next, open === 'k' ? 'regex' : open === '(' ? 'divide' : 'both')
                return [[next, 0]]
            }
            case ']':
                token(next, 'divide')
                return [[next, 0]]
            case '+':
            case '-': {
                if (character === '-' && after === '-' && text[index + 2] === '>' && next.lineStart) {
                    // `-->` at the start of a line is a comment in a classic script
                    next.context = 'line'
                    return [[next, 2]]
                }
                if (after === character) {
                    // `++` where an expression can start (or at the start of a line) is a prefix, and an operand
                    // follows; after a postfix `++` a `/` divides
                    token(next, next.lineStart || next.slash === 'regex' ? 'regex' : next.slash)
                    return [[next, 1]]
                }
                token(next, 'regex')
                return [[next, 0]]
            }
            case '<': {
                token(next, 'regex')
                // `<!--` starts a comment in a classic script; in a module it is `<`, `!` and `--`
                if (text.startsWith('!--', index + 1))
                    return [
                        [{ ...next, context: 'line' }, 3],
                        [next, 0],
                    ]
                return [[next, 0]]
            }
            case '.':
                if (after !== undefined && /\d/.test(after)) {
                    next.word = character
                    next.lineStart = false
                    return [[next, 0]]
                }
                if (after === '.' && text[index + 2] === '.') {
                    token(next, 'regex')
                    return [[next, 2]]
                }
                token(next, 'regex')
                next.member = true
                return [[next, 0]]
            case '?':
                token(next, 'regex')
                if (after === '.' && !/\d/.test(text[index + 2] ?? '')) {
                    next.member = true
                    return [[next, 1]]
                }
                return [[next, 0]]
            default:
                token(next, 'regex')
                return [[next, 0]]
        }
    }
}
