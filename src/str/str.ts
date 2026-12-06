// String helpers. There is deliberately no pluralizer: nothing in the framework derives a name by pluralizing.
import { getRandomValues, randomBytes } from 'node:crypto'
import { refuseOutsideStep } from '../scope/index.ts'

function words(text: string): string[] {
    return text
        .normalize('NFKD')
        .replace(/[̀-ͯ]/g, '')
        .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
        .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
        .split(/[^A-Za-z0-9]+/)
        .filter(Boolean)
}

const capitalize = (word: string) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase()

/** `'Hello World!'` → `'hello-world'`. Accents are removed; anything else that is not a letter or digit separates words. */
export function slug(text: string, separator = '-'): string {
    return words(text)
        .map((word) => word.toLowerCase())
        .join(separator)
}

/** `'publishedAt'` → `'published_at'`. */
export function snake(text: string): string {
    return slug(text, '_')
}

/** `'published_at'` → `'published-at'`. */
export function kebab(text: string): string {
    return slug(text, '-')
}

/** `'published_at'` → `'publishedAt'`. */
export function camel(text: string): string {
    const [first = '', ...rest] = words(text)
    return first.toLowerCase() + rest.map(capitalize).join('')
}

/** `'blog_post'` → `'BlogPost'`. */
export function studly(text: string): string {
    return words(text).map(capitalize).join('')
}

/** `'the quick brown fox'` → `'The Quick Brown Fox'`. */
export function title(text: string): string {
    return text.replace(/\p{L}[\p{L}'’]*/gu, (word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
}

/** Cuts text to `length` characters (not counting the ending) and adds `end` when it was cut. */
export function limit(text: string, length: number, end = '…'): string {
    const characters = [...text]
    return characters.length <= length ? text : `${characters.slice(0, length).join('').trimEnd()}${end}`
}

/** Replaces characters with `character` from `start` (negative counts from the end) for `length` characters. */
export function mask(text: string, character: string, start: number, length?: number): string {
    const characters = [...text]
    const from = start < 0 ? Math.max(0, characters.length + start) : Math.min(start, characters.length)
    const to = length === undefined ? characters.length : Math.min(characters.length, from + length)
    return characters.map((value, index) => (index >= from && index < to ? character : value)).join('')
}

/** A random string of URL-safe characters (`A–Z a–z 0–9 - _`), from the system's secure random source. */
export function random(length = 32): string {
    refuseOutsideStep('made a random string with random()', 'random')
    return randomBytes(Math.ceil((length * 3) / 4) + 2)
        .toString('base64url')
        .slice(0, length)
}

/** A version 7 UUID: time-ordered, so rows inserted later sort later. */
export function uuid(timestamp: number = Number(Temporal.Now.instant().epochMilliseconds)): string {
    refuseOutsideStep('made a UUID with uuid()', 'random')
    const bytes = getRandomValues(new Uint8Array(16))
    const time = BigInt(timestamp)
    for (let index = 0; index < 6; index++) bytes[index] = Number((time >> BigInt(8 * (5 - index))) & 0xffn)
    bytes[6] = (bytes[6]! & 0x0f) | 0x70
    bytes[8] = (bytes[8]! & 0x3f) | 0x80
    const hex = Buffer.from(bytes).toString('hex')
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

const crockford = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'

/** A ULID: 26 characters, time-ordered, case-insensitive. */
export function ulid(timestamp: number = Number(Temporal.Now.instant().epochMilliseconds)): string {
    refuseOutsideStep('made a ULID with ulid()', 'random')
    let time = ''
    let rest = timestamp
    for (let index = 0; index < 10; index++) {
        time = crockford[rest % 32] + time
        rest = Math.floor(rest / 32)
    }
    const bytes = getRandomValues(new Uint8Array(16))
    let randomPart = ''
    for (let index = 0; index < 16; index++) randomPart += crockford[bytes[index]! % 32]
    return time + randomPart
}

/** Whether `value` matches `pattern`, where `*` matches any run of characters: `matches('admin/*', path)`. */
export function matches(pattern: string | readonly string[], value: string): boolean {
    const patterns = typeof pattern === 'string' ? [pattern] : pattern
    return patterns.some((one) => {
        if (one === value) return true
        const expression = one
            .split('*')
            .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
            .join('.*')
        return new RegExp(`^${expression}$`, 's').test(value)
    })
}

const htmlEntities: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }

/** Escapes the five characters that are special in HTML text and attribute values. */
export function escapeHtml(text: string): string {
    return text.replace(/[&<>"']/g, (character) => htmlEntities[character]!)
}
