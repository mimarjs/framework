// Seeded random inputs for the fuzz tests of the hand-written parsers. Each property sees FUZZ_RUNS inputs (default
// 300) made from a seed: FUZZ_SEED when it is set, else a new one per run. A failure names the seed and the input, and
// `FUZZ_SEED=<seed>` makes the same inputs again.
import { AssertionError } from 'node:assert'
import { inspect } from 'node:util'

export const seed = process.env.FUZZ_SEED === undefined ? Math.floor(Math.random() * 2 ** 32) : Number(process.env.FUZZ_SEED)
export const runs = Number(process.env.FUZZ_RUNS ?? 300)

/** A small, fast generator (mulberry32): the same seed gives the same numbers on every platform. */
export class Random {
    #state: number

    constructor(state: number) {
        this.#state = state >>> 0
    }

    /** A number in [0, 1). */
    next(): number {
        this.#state = (this.#state + 0x6d2b79f5) >>> 0
        let t = this.#state
        t = Math.imul(t ^ (t >>> 15), t | 1)
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
        return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32
    }

    /** A whole number from 0 to `below - 1`. */
    int(below: number): number {
        return Math.floor(this.next() * below)
    }

    chance(probability: number): boolean {
        return this.next() < probability
    }

    pick<T>(items: readonly T[]): T {
        return items[this.int(items.length)]!
    }

    /** Up to `maxLength` pieces from `pieces`, joined: single characters, or tokens such as `%2F` or `..`. */
    string(pieces: readonly string[], maxLength: number): string {
        let text = ''
        const length = this.int(maxLength + 1)
        for (let index = 0; index < length; index++) text += this.pick(pieces)
        return text
    }

    /** Random bytes. */
    bytes(maxLength: number): Uint8Array {
        const bytes = new Uint8Array(this.int(maxLength + 1))
        for (let index = 0; index < bytes.length; index++) bytes[index] = this.int(256)
        return bytes
    }
}

const printable = Array.from({ length: 95 }, (_, index) => String.fromCharCode(32 + index))

/** Printable ASCII. */
export const ascii: readonly string[] = printable

/** Printable ASCII and the tokens parsers get wrong: encodings, separators, dots, quotes, controls and odd Unicode. */
export const hostile: readonly string[] = [
    ...printable,
    ...['%', '%2F', '%2f', '%2e', '%2E', '%2e%2e', '..', '.', '/', '//', '\\', '%5C', '%00', '%0A', '%0D', '%FF', '%C0%AE'],
    ...['%E2%80%A8', '%ZZ', '%u002e', '\u0000', '\t', '\r', '\n', '\r\n', ' ', '\ud800', '\udfff', '😀', 'é', 'é'],
    ...['ﬀ', '‮', '__proto__', 'constructor', 'prototype', '[', ']', '[]', '{', '}', '"', "'", ';', '=', '&', '?', '#'],
]

/** Characters a header value may hold (no controls), with the tokens of the header formats. */
export const headerSafe: readonly string[] = [
    ...printable,
    ...['%', '%2F', '%00', '%FF', '%E2%80%A8', '"', ';', '=', ',', ' ', '\t', '__proto__', 'é', 'ÿ'],
]

/**
 * Checks `property` for `runs` inputs from `generate`. A failure is re-thrown with the input and the seed that makes it
 * again.
 */
export async function forAll<T>(
    generate: (random: Random) => T,
    property: (input: T) => void | Promise<void>,
    options: { readonly runs?: number } = {},
): Promise<void> {
    const random = new Random(seed)
    const count = options.runs ?? runs
    for (let index = 0; index < count; index++) {
        const input = generate(random)
        try {
            await property(input)
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error)
            throw new AssertionError({
                message: `${message}\n  input: ${inspect(input, { depth: 4, maxStringLength: 20_000 })}\n  run ${index + 1} of ${count}; repeat with FUZZ_SEED=${seed}`,
            })
        }
    }
}
