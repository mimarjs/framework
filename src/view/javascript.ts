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
 * What a `/` after a word starts. After `return`, `typeof`, `instanceof`, `in`, `new`, `delete`, `void`, `throw`,
 * `case`, `do`, `else`, `extends` and `default` it starts a regular expression (`default` is a reserved word, so only
 * `export default` puts a `/` right after it: in a switch, a `:` follows it). `yield`, `await` and `of` are keywords
 * in some code and names in other code, so a `/` after them can do both. After any other word it divides.
 */
function slashAfter(word: string): State['slash'] {
    switch (word.length) {
        case 2:
            return word === 'in' || word === 'do' ? 'regex' : word === 'of' ? 'both' : 'divide'
        case 3:
            return word === 'new' ? 'regex' : 'divide'
        case 4:
            return word === 'void' || word === 'case' || word === 'else' ? 'regex' : 'divide'
        case 5:
            return word === 'throw' ? 'regex' : word === 'yield' || word === 'await' ? 'both' : 'divide'
        case 6:
            return word === 'return' || word === 'typeof' || word === 'delete' ? 'regex' : 'divide'
        case 7:
            return word === 'default' || word === 'extends' ? 'regex' : 'divide'
        case 10:
            return word === 'instanceof' ? 'regex' : 'divide'
        default:
            return 'divide'
    }
}

/** A line terminator: a line feed, a carriage return, U+2028 or U+2029. */
function lineTerminator(code: number): boolean {
    return code === 10 || code === 13 || code === 0x2028 || code === 0x2029
}

/** White space or a line terminator, as `\s` matches it. */
function whiteSpace(code: number): boolean {
    if (code < 0x80) return code === 32 || (code >= 9 && code <= 13)
    return (
        code === 0xa0 ||
        code === 0x1680 ||
        (code >= 0x2000 && code <= 0x200a) ||
        code === 0x2028 ||
        code === 0x2029 ||
        code === 0x202f ||
        code === 0x205f ||
        code === 0x3000 ||
        code === 0xfeff
    )
}

/** Part of an identifier, keyword or number. JavaScript has no punctuator outside ASCII. */
function wordCharacter(code: number): boolean {
    if (code >= 97) return code <= 122 || (code >= 0x80 && !whiteSpace(code))
    return (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || code === 95 || code === 36 || code === 92 || code === 35
}

function digit(code: number): boolean {
    return code >= 48 && code <= 57
}

/** A number of digits only, after which a `.` is a decimal point. */
function digits(word: string): boolean {
    if (word === '') return false
    for (let index = 0; index < word.length; index++) if (!digit(word.charCodeAt(index))) return false
    return true
}

/** The most readings followed at once; past it, the text counts as unreadable. */
const maximum = 64

/** What reading one character can give besides the index of the next character to read. */
const dead = -1
const forks = -2

function same(one: State, other: State): boolean {
    return (
        one.context === other.context &&
        one.slash === other.slash &&
        one.nesting === other.nesting &&
        one.word === other.word &&
        one.previous === other.previous &&
        one.member === other.member &&
        one.lineStart === other.lineStart &&
        one.escape === other.escape &&
        one.newline === other.newline &&
        one.skip === other.skip
    )
}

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

/** The readings without repeats: two equal readings read the rest alike. */
function distinct(states: State[]): State[] {
    if (states.length < 2) return states
    const kept: State[] = []
    if (states.length <= 8) {
        for (const state of states) if (!kept.some((other) => same(state, other))) kept.push(state)
        return kept
    }
    const seen = new Set<string>()
    for (const state of states) {
        const name = key(state)
        if (seen.has(name)) continue
        seen.add(name)
        kept.push(state)
    }
    return kept
}

/** Ends the word being read: what a `/` after it starts depends on it. */
function endWord(state: State): void {
    if (state.word === '') return
    const word = state.member ? '' : state.word
    state.slash = slashAfter(word)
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

/**
 * The JavaScript lexer of one <script> element's text. While one reading is followed it is read in place, a run of
 * characters at a time; where the text can be read two ways, every reading is followed one character at a time
 * until they come back to one.
 */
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
        let index = 0
        if (this.#start && text.length > 0) {
            this.#start = false
            // `#!` at the very start: a comment to the end of the line
            if (text.startsWith('#!')) {
                this.#states[0]!.context = 'line'
                index = 2
            }
        }
        while (!this.#unreadable && index < text.length && this.#states.length > 0) {
            if (this.#states.length === 1) index = this.#alone(this.#states[0]!, text, index)
            else index = this.#together(text, index)
        }
    }

    /** Reads the one reading on, in place, until the text ends or it forks. Returns the index reached. */
    #alone(state: State, text: string, index: number): number {
        let at = index + state.skip
        state.skip = 0
        while (at < text.length) {
            const next = state.context === 'code' ? this.#code(state, text, at) : this.#advance(state, text, at)
            if (next >= 0) at = next
            else {
                this.#states = next === dead ? [] : this.#fork(state, text, at)
                return at + 1
            }
        }
        return at
    }

    /** Reads every reading on by one character, in step. Returns the index reached. */
    #together(text: string, index: number): number {
        const next: State[] = []
        for (const state of this.#states) {
            if (state.skip > 0) {
                state.skip--
                next.push(state)
                continue
            }
            const to = this.#advance(state, text, index)
            if (to === dead) continue
            if (to === forks) next.push(...this.#fork(state, text, index))
            else {
                state.skip = to - index - 1
                next.push(state)
            }
        }
        this.#states = distinct(next)
        if (this.#states.length > maximum) this.#unreadable = true
        return index + 1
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
     * Reads one reading on from a character, in place, as far as nothing could read it two ways. Returns the index of
     * the next character to read; `dead` when the reading cannot be JavaScript (a string or regular expression runs
     * past the end of its line); `forks` when the character can be read two ways, which #fork reads.
     */
    #advance(state: State, text: string, index: number): number {
        switch (state.context) {
            case 'single':
            case 'double':
            case 'template': {
                const quote = state.context === 'single' ? 39 : state.context === 'double' ? 34 : 96
                for (let at = index; at < text.length; at++) {
                    const code = text.charCodeAt(at)
                    if (state.escape) {
                        state.escape = false
                        // a line continuation: the backslash takes the whole line break
                        if (code === 13 && text.charCodeAt(at + 1) === 10) at++
                    } else if (code === 92) state.escape = true
                    else if (code === quote) {
                        state.context = 'code'
                        token(state, 'divide')
                        return at + 1
                    } else if (quote !== 96) {
                        if (code === 10 || code === 13) return dead
                    } else if (code === 36 && text.charCodeAt(at + 1) === 123) {
                        state.context = 'code'
                        state.nesting += '$'
                        token(state, 'regex')
                        return at + 2
                    }
                }
                return text.length
            }
            case 'line':
                for (let at = index; at < text.length; at++) {
                    if (!lineTerminator(text.charCodeAt(at))) continue
                    state.context = 'code'
                    state.lineStart = true
                    return at + 1
                }
                return text.length
            case 'block':
                for (let at = index; at < text.length; at++) {
                    const code = text.charCodeAt(at)
                    if (code === 42 && text.charCodeAt(at + 1) === 47) {
                        state.context = 'code'
                        if (state.newline) state.lineStart = true
                        state.newline = false
                        return at + 2
                    }
                    if (lineTerminator(code)) state.newline = true
                }
                return text.length
            case 'regex':
            case 'class':
                for (let at = index; at < text.length; at++) {
                    const code = text.charCodeAt(at)
                    if (lineTerminator(code)) return dead
                    if (state.escape) state.escape = false
                    else if (code === 92) state.escape = true
                    else if (state.context === 'class') {
                        if (code === 93) state.context = 'regex'
                    } else if (code === 91) state.context = 'class'
                    else if (code === 47) {
                        state.context = 'code'
                        // the flags are read as a word, after which a `/` divides
                        token(state, 'divide')
                        return at + 1
                    }
                }
                return text.length
            case 'code':
                return this.#code(state, text, index)
        }
    }

    #code(state: State, text: string, index: number): number {
        const code = text.charCodeAt(index)
        const after = text.charCodeAt(index + 1)
        if (wordCharacter(code) || (code === 46 && digit(state.word.charCodeAt(0)) && digits(state.word)))
            return this.#word(state, text, index)
        endWord(state)
        if (whiteSpace(code)) {
            let at = index
            for (; at < text.length; at++) {
                const space = text.charCodeAt(at)
                if (!whiteSpace(space)) break
                if (lineTerminator(space)) state.lineStart = true
            }
            return at
        }
        switch (code) {
            case 34:
            case 39:
            case 96:
                state.context = code === 34 ? 'double' : code === 39 ? 'single' : 'template'
                state.lineStart = false
                return index + 1
            case 47:
                if (after === 47 || after === 42) {
                    state.context = after === 47 ? 'line' : 'block'
                    state.newline = false
                    return index + 2
                }
                if (state.slash === 'both') return forks
                if (state.slash === 'regex') {
                    state.context = 'regex'
                    state.escape = false
                    state.lineStart = false
                    state.previous = ''
                    state.member = false
                } else token(state, 'regex')
                return index + 1
            case 123:
                state.nesting += '{'
                token(state, 'regex')
                return index + 1
            case 125: {
                const open = state.nesting.at(-1)
                state.nesting = state.nesting.slice(0, -1)
                if (open === '$') {
                    state.context = 'template'
                    state.escape = false
                    state.lineStart = false
                } else token(state, 'both')
                return index + 1
            }
            case 40: {
                const previous = state.previous
                const kind =
                    previous === 'if' || previous === 'for' || previous === 'while' || previous === 'with'
                        ? 'k'
                        : previous === 'await'
                          ? 'm'
                          : '('
                state.nesting += kind
                token(state, 'regex')
                return index + 1
            }
            case 41: {
                const open = state.nesting.at(-1)
                if (open !== undefined && open !== '{' && open !== '$') state.nesting = state.nesting.slice(0, -1)
                token(state, open === 'k' ? 'regex' : open === '(' ? 'divide' : 'both')
                return index + 1
            }
            case 93:
                token(state, 'divide')
                return index + 1
            case 43:
            case 45:
                if (code === 45 && after === 45 && text.charCodeAt(index + 2) === 62 && state.lineStart) {
                    // `-->` at the start of a line is a comment in a classic script
                    state.context = 'line'
                    return index + 3
                }
                if (after === code) {
                    // `++` where an expression can start (or at the start of a line) is a prefix, and an operand
                    // follows; after a postfix `++` a `/` divides
                    token(state, state.lineStart || state.slash === 'regex' ? 'regex' : state.slash)
                    return index + 2
                }
                token(state, 'regex')
                return index + 1
            case 60:
                // `<!--` starts a comment in a classic script; in a module it is `<`, `!` and `--`
                if (text.startsWith('!--', index + 1)) return forks
                token(state, 'regex')
                return index + 1
            case 46:
                if (digit(after)) {
                    state.word = '.'
                    state.lineStart = false
                    return index + 1
                }
                token(state, 'regex')
                if (after === 46 && text.charCodeAt(index + 2) === 46) return index + 3
                state.member = true
                return index + 1
            case 63:
                token(state, 'regex')
                if (after === 46 && !digit(text.charCodeAt(index + 2))) {
                    state.member = true
                    return index + 2
                }
                return index + 1
            default:
                token(state, 'regex')
                return index + 1
        }
    }

    /** Reads an identifier, keyword or number on to its end (a `.` belongs to a number of digits only). */
    #word(state: State, text: string, index: number): number {
        let number = digits(state.word)
        let empty = state.word === ''
        let at = index
        for (; at < text.length; at++) {
            const code = text.charCodeAt(at)
            if (code === 46) {
                if (!number) break
                number = false
            } else if (wordCharacter(code)) number = (number || empty) && digit(code)
            else break
            empty = false
        }
        state.word += text.slice(index, at)
        state.lineStart = false
        return at
    }

    /** The two readings of a `/` after `}`, `yield`, `await` or `of`, or of `<!--`; the word before it has ended. */
    #fork(state: State, text: string, index: number): State[] {
        if (text.charCodeAt(index) === 47) {
            const divide = { ...state }
            token(divide, 'regex')
            return [{ ...state, context: 'regex', escape: false, lineStart: false, previous: '', member: false }, divide]
        }
        token(state, 'regex')
        return [{ ...state, context: 'line', skip: 3 }, state]
    }
}
