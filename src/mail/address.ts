// Recipients: an address string, `{ address, name }`, or any object with an `email` (a User works as it is), alone or
// in a list. Addresses are checked before any transport is called, and names cannot break a header.
import { domainToASCII } from 'node:url'
import { MimarError } from '../errors/index.ts'

/** One recipient as the application gives it. */
export type AddressInput =
    | string
    | { readonly address: string; readonly name?: string | null }
    | { readonly email: string; readonly name?: string | null }

/** One or more recipients. */
export type Recipients = AddressInput | readonly AddressInput[]

/** A checked address. */
export interface MailAddress {
    readonly address: string
    readonly name: string | null
}

/** Thrown when a recipient or sender is not an email address. Nothing has been sent. */
export class InvalidAddressError extends MimarError {
    constructor(message: string) {
        super('E_INVALID_ADDRESS', message)
    }
}

// A practical check, not RFC 5322: one @, a local part and a dotted domain, no spaces, no angle brackets.
const addressPattern = /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[^\s@<>()[\]\\,;:".]{2,}$/

// No control character (C0, DEL or C1) belongs in an address, and bidirectional formatting characters make one read as
// something it is not.
const hiddenCharacters = /[\p{Cc}\p{Bidi_Control}]/u

/**
 * An address's domain in ASCII (`xn--mnchen-3ya.de`), or null when it is neither a host name nor a bracketed literal.
 * The conversion maps look-alikes to ASCII (a full-width comma becomes a comma, which would add a recipient), so it is
 * the converted domain that is checked, and a domain that does not convert is refused, never used as it was given.
 */
export function asciiDomain(domain: string): string | null {
    if (/^\[[A-Za-z0-9.:-]+\]$/.test(domain)) return domain
    const ascii = /^[\x20-\x7e]*$/.test(domain) ? domain : domainToASCII(domain)
    return /^[A-Za-z0-9.-]+$/.test(ascii) ? ascii : null
}

/** Checks one address; `role` names it in the error ("A recipient", "The sender"). */
export function checkAddress(input: unknown, role = 'A recipient'): MailAddress {
    let address: unknown
    let name: unknown = null
    if (typeof input === 'string') address = input
    else if (typeof input === 'object' && input !== null) {
        const object = input as { address?: unknown; email?: unknown; name?: unknown }
        address = object.address ?? object.email
        name = object.name ?? null
    }
    if (typeof address !== 'string') {
        throw new InvalidAddressError(`${role} is not an address: give "ada@example.com", { address, name }, or a row with an email.`)
    }
    const trimmed = address.trim()
    if (
        !addressPattern.test(trimmed) ||
        hiddenCharacters.test(trimmed) ||
        asciiDomain(trimmed.slice(trimmed.lastIndexOf('@') + 1)) === null
    ) {
        throw new InvalidAddressError(`${role} "${trimmed.slice(0, 100)}" is not an email address.`)
    }
    if (name !== null && typeof name !== 'string') throw new InvalidAddressError(`${role}'s name is not text.`)
    // A line break in a name would let it write a header of its own.
    const cleanName = typeof name === 'string' ? name.replace(/[\r\n]+/g, ' ').trim() : null
    return Object.freeze({ address: trimmed, name: cleanName === '' ? null : cleanName })
}

/** Checks a recipient or a list of them. */
export function checkRecipients(input: Recipients, role = 'A recipient'): MailAddress[] {
    const list: readonly unknown[] = Array.isArray(input) ? input : [input]
    return list.map((item) => checkAddress(item, role))
}

/** `Ada Lovelace <ada@example.com>`, or the bare address. */
export function formatAddress(address: MailAddress): string {
    return address.name === null ? address.address : `${address.name} <${address.address}>`
}
