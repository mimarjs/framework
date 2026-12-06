// The MIME composer: a built message as an RFC 5322 message, for the transports that send raw mail (SMTP, SES, the log).
// Headers are folded and, when they hold more than printable ASCII, written as RFC 2047 encoded words; text parts are
// quoted-printable UTF-8, files base64, and file names RFC 2231 parameters. Nothing a message carries can start a header
// or a part of its own: line breaks never reach a header, and boundaries come from a hash of the message's random id.
import { createHash } from 'node:crypto'
import { domainToASCII } from 'node:url'
import { MimarError } from '../errors/index.ts'
import type { MailAddress } from './address.ts'
import type { BuiltMessage, MailAttachment } from './transport.ts'

const CRLF = '\r\n'
const encoder = new TextEncoder()

/** Thrown when a header or a file's type cannot be written safely. Nothing has been sent. */
export class MailHeaderError extends MimarError {
    constructor(message: string) {
        super('E_MAIL_HEADER', message)
    }
}

/** Headers a mailable cannot set: the message's own addresses, subject, dates and structure. */
export const reservedHeaders: readonly string[] = Object.freeze([
    'bcc',
    'cc',
    'content-disposition',
    'content-id',
    'content-transfer-encoding',
    'content-type',
    'date',
    'from',
    'message-id',
    'mime-version',
    'reply-to',
    'return-path',
    'sender',
    'subject',
    'to',
])

/** A header name: printable ASCII without a colon or a space (RFC 5322 field-name). */
export function isHeaderName(name: string): boolean {
    return /^[!-9;-~]+$/.test(name)
}

/** A type such as `application/pdf`, optionally with a charset: anything else could write a header. */
export function isContentType(type: string): boolean {
    return /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*(; ?charset=[a-z0-9._-]+)?$/i.test(type)
}

function isPrintableAscii(text: string): boolean {
    return /^[\x20-\x7e]*$/.test(text)
}

/** RFC 2047 encoded words of at most 75 characters, split between characters, never inside one. */
function encodedWords(text: string): string[] {
    const words: string[] = []
    let chunk: number[] = []
    const flush = () => {
        if (chunk.length > 0) words.push(`=?UTF-8?B?${Buffer.from(chunk).toString('base64')}?=`)
        chunk = []
    }
    for (const character of text) {
        const bytes = encoder.encode(character)
        // 36 bytes are 48 base64 characters: with `=?UTF-8?B?` and `?=` a word is 60 long, so a line stays within 76.
        if (chunk.length + bytes.length > 36) flush()
        chunk.push(...bytes)
    }
    flush()
    return words
}

/**
 * Unstructured text (a subject, a header's value): as it is when it is printable ASCII that folds, else encoded words.
 * Text that looks like an encoded word is encoded too, so that a reader shows it as it was written.
 */
function unstructured(text: string): string {
    if (isPrintableAscii(text) && !text.includes('=?') && text.split(' ').every((word) => word.length <= 70)) return text
    return encodedWords(text).join(' ')
}

/** A display name: an atom, a quoted string, or encoded words. */
function phrase(name: string): string {
    if (/^[A-Za-z0-9!#$%&'*+\-/=?^_`{|}~ ]+$/.test(name) && !name.includes('=?')) return name
    if (isPrintableAscii(name) && !name.includes('=?')) return `"${name.replace(/[\\"]/g, '\\$&')}"`
    return encodedWords(name).join(' ')
}

/** An address with its domain in ASCII (`ada@xn--mnchen-3ya.de`). A local part beyond ASCII stays UTF-8 (SMTPUTF8). */
export function addressSpec(address: string): string {
    // Checked addresses pass; this guards messages that a custom transport or a test built by hand.
    // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what this refuses.
    if (!/^[^\s\u0000-\u001f\u007f<>,;"]+@[^\s\u0000-\u001f\u007f<>,;"@]+$/.test(address)) {
        throw new MailHeaderError(`${JSON.stringify(address.slice(0, 100))} is not an address that can go in a header.`)
    }
    const at = address.lastIndexOf('@')
    const domain = address.slice(at + 1)
    const ascii = isPrintableAscii(domain) ? domain : domainToASCII(domain)
    return `${address.slice(0, at)}@${ascii === '' ? domain : ascii}`
}

/** `Ada Lovelace <ada@example.com>`, safe for a header. */
export function mailbox(address: MailAddress): string {
    const spec = addressSpec(address.address)
    return address.name === null ? spec : `${phrase(address.name)} <${spec}>`
}

/** A header line, folded at spaces so that lines stay within 78 characters where they can. */
function header(name: string, value: string): string {
    const lines: string[] = []
    let line = `${name}: ${value}`
    // A fold leaves at least one character of the value on the first line, and of the text on each line after.
    let earliest = name.length + 2
    while (line.length > 78) {
        let cut = line.lastIndexOf(' ', 78)
        // No space to fold at before 78: fold at the next one, as lines may run to 998.
        if (cut < earliest) cut = line.indexOf(' ', 79)
        if (cut === -1) break
        lines.push(line.slice(0, cut))
        line = line.slice(cut)
        earliest = 1
    }
    lines.push(line)
    return lines.join(CRLF)
}

/** RFC 5322 date: `Sun, 06 Dec 2026 14:30:00 +0000`. */
function rfc5322Date(instant: Temporal.Instant): string {
    const date = instant.toZonedDateTimeISO('UTC')
    const day = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'][date.dayOfWeek - 1]
    const month = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][date.month - 1]
    const two = (value: number) => String(value).padStart(2, '0')
    return `${day}, ${two(date.day)} ${month} ${date.year} ${two(date.hour)}:${two(date.minute)}:${two(date.second)} +0000`
}

const from = encoder.encode('From ')

function startsFrom(bytes: Uint8Array, index: number): boolean {
    return from.every((byte, offset) => bytes[index + offset] === byte)
}

/** One line of text as quoted-printable, in lines of at most 76 characters. */
function quotedPrintableLine(line: string): string {
    const bytes = encoder.encode(line)
    let out = ''
    let current = ''
    for (let index = 0; index < bytes.length; index++) {
        const byte = bytes[index]!
        const last = index === bytes.length - 1
        let token: string
        if ((byte === 0x20 || byte === 0x09) && last) token = byte === 0x20 ? '=20' : '=09'
        else if (byte === 0x3d || byte < 0x20 || byte > 0x7e) {
            token = byte === 0x09 ? '\t' : `=${byte.toString(16).toUpperCase().padStart(2, '0')}`
        } else token = String.fromCharCode(byte)
        if (current.length + token.length > 75) {
            out += `${current}=${CRLF}`
            current = ''
        }
        // A line that starts with a dot or with "From " is changed by some servers on the way, and one that starts with
        // "--" could be read as a boundary: encode its first character, so no line of a text part starts with either.
        if (
            current === '' &&
            (token === '.' || (token === 'F' && startsFrom(bytes, index)) || (token === '-' && bytes[index + 1] === 0x2d))
        ) {
            token = `=${byte.toString(16).toUpperCase()}`
        }
        current += token
    }
    return out + current
}

function quotedPrintable(text: string): string {
    return text.replace(/\r\n?/g, '\n').split('\n').map(quotedPrintableLine).join(CRLF)
}

function base64Lines(bytes: Uint8Array): string {
    const encoded = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64')
    const lines: string[] = []
    for (let start = 0; start < encoded.length; start += 76) lines.push(encoded.slice(start, start + 76))
    return lines.join(CRLF)
}

/** A header parameter: `name="value"`, or RFC 2231 (`name*0*=UTF-8''…`) for text beyond printable ASCII or a long one. */
function parameter(name: string, value: string): string {
    if (isPrintableAscii(value) && value.length <= 60) return `${name}="${value.replace(/[\\"]/g, '\\$&')}"`
    const encoded = [...encoder.encode(value)]
        .map((byte) =>
            /[A-Za-z0-9!#$&+\-.^_`|~]/.test(String.fromCharCode(byte)) && byte < 0x80
                ? String.fromCharCode(byte)
                : `%${byte.toString(16).toUpperCase().padStart(2, '0')}`,
        )
        .join('')
    // Continuations of at most 60 characters, never splitting a %XX escape.
    const pieces: string[] = []
    let rest = encoded
    while (rest.length > 0) {
        let length = Math.min(60, rest.length)
        const percent = rest.lastIndexOf('%', length - 1)
        if (percent > length - 3 && percent !== -1 && length < rest.length) length = percent
        pieces.push(rest.slice(0, length))
        rest = rest.slice(length)
    }
    return pieces.map((piece, index) => `${name}*${index}*=${index === 0 ? "UTF-8''" : ''}${piece}`).join('; ')
}

/** A file name without folders or control characters. */
function cleanFilename(name: string): string {
    // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what this removes.
    const visible = name.replace(/[\u0000-\u001f\u007f]/g, '')
    const base = visible.split(/[/\\]/).pop() ?? ''
    return base.trim() === '' ? 'attachment' : base.trim()
}

interface Part {
    readonly headers: readonly (readonly [string, string])[]
    readonly body: string
}

function textPart(subtype: 'plain' | 'html', text: string): Part {
    return {
        headers: [
            ['Content-Type', `text/${subtype}; charset=utf-8`],
            ['Content-Transfer-Encoding', 'quoted-printable'],
        ],
        body: quotedPrintable(text),
    }
}

function filePart(attachment: MailAttachment): Part {
    if (!isContentType(attachment.contentType)) {
        throw new MailHeaderError(
            `The attachment ${JSON.stringify(cleanFilename(attachment.filename))} has the type ${JSON.stringify(attachment.contentType)}, which is not a type such as application/pdf.`,
        )
    }
    const filename = cleanFilename(attachment.filename)
    const inline = attachment.contentId !== null
    if (inline && !/^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+$/.test(attachment.contentId!)) {
        throw new MailHeaderError(`An inline file has the content id ${JSON.stringify(attachment.contentId)}, which cannot go in a header.`)
    }
    return {
        headers: [
            ['Content-Type', `${attachment.contentType}; ${parameter('name', filename)}`],
            ['Content-Transfer-Encoding', 'base64'],
            ['Content-Disposition', `${inline ? 'inline' : 'attachment'}; ${parameter('filename', filename)}`],
            ...(inline ? [['Content-ID', `<${attachment.contentId}>`] as const] : []),
        ],
        body: base64Lines(attachment.content),
    }
}

function multipart(subtype: 'mixed' | 'alternative' | 'related', parts: readonly Part[], boundary: string): Part {
    const body = `${parts.map((part) => `--${boundary}${CRLF}${serialize(part)}${CRLF}`).join('')}--${boundary}--`
    return { headers: [['Content-Type', `multipart/${subtype}; boundary="${boundary}"`]], body }
}

function serialize(part: Part): string {
    return `${part.headers.map(([name, value]) => header(name, value)).join(CRLF)}${CRLF}${CRLF}${part.body}`
}

/**
 * The message as RFC 5322 bytes: `From`, `To`, `Cc` and the rest, never `Bcc` (the envelope carries those recipients).
 * The structure is the smallest that holds the parts: text/plain alone, multipart/alternative with the HTML part,
 * multipart/related around the HTML and its inline images, multipart/mixed around everything and the attachments.
 */
export function composeMime(message: BuiltMessage): Uint8Array {
    if (!/^[A-Za-z0-9!#$%&'*+/=?^_`{|}~.-]+@[A-Za-z0-9.-]+$/.test(message.id)) {
        throw new MailHeaderError(`The message id ${JSON.stringify(message.id.slice(0, 100))} cannot go in a header.`)
    }
    let boundaries = 0
    const boundary = () => `mimar-${createHash('sha256').update(`${message.id}:${boundaries++}`).digest('hex').slice(0, 32)}`
    const inline = message.attachments.filter((attachment) => attachment.contentId !== null)
    const files = message.attachments.filter((attachment) => attachment.contentId === null)
    let body: Part
    if (message.html === '') body = textPart('plain', message.text)
    else {
        const htmlPart = textPart('html', message.html)
        const related = inline.length > 0 ? multipart('related', [htmlPart, ...inline.map(filePart)], boundary()) : htmlPart
        body = multipart('alternative', [textPart('plain', message.text), related], boundary())
    }
    const loose = message.html === '' ? [...inline, ...files] : files
    if (loose.length > 0) body = multipart('mixed', [body, ...loose.map(filePart)], boundary())

    const lines: string[] = [header('From', mailbox(message.from))]
    if (message.replyTo.length > 0) lines.push(header('Reply-To', message.replyTo.map(mailbox).join(', ')))
    if (message.to.length > 0) lines.push(header('To', message.to.map(mailbox).join(', ')))
    if (message.cc.length > 0) lines.push(header('Cc', message.cc.map(mailbox).join(', ')))
    if (message.to.length === 0 && message.cc.length === 0) lines.push('To: undisclosed-recipients:;')
    lines.push(header('Subject', unstructured(message.subject)))
    lines.push(`Date: ${rfc5322Date(message.date)}`)
    lines.push(header('Message-ID', `<${message.id}>`))
    lines.push('MIME-Version: 1.0')
    for (const [name, value] of Object.entries(message.headers)) {
        if (!isHeaderName(name) || reservedHeaders.includes(name.toLowerCase())) {
            throw new MailHeaderError(`The header ${JSON.stringify(name)} cannot be set by a mailable.`)
        }
        lines.push(header(name, unstructured(value.replace(/[\r\n]+/g, ' '))))
    }
    return encoder.encode(`${lines.join(CRLF)}${CRLF}${serialize(body)}${CRLF}`)
}
