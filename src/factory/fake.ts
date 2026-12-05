// The fake data generator factories receive: names, text, numbers, instants, identifiers. It is in-house and small,
// with one seedable source, so a seed (FAKER_SEED) gives the same values on every machine. Emails, URLs and phone
// numbers use reserved example domains and fictional numbers, so nothing it makes can reach a real person.
import { randomBytes } from 'node:crypto'
import { MimarError } from '../errors/index.ts'
import type { PasswordHash } from '../hash/index.ts'
import { currentScope } from '../scope/index.ts'
import { type DurationInput, parseDurationMilliseconds } from '../support/index.ts'

/** Splits a list written as words on lines. */
const list = (text: string): readonly string[] => Object.freeze(text.trim().split(/\s+/))

const firstNames = list(`
    Ada Alan Amara Ana Arjun Beatriz Bjorn Carmen Chen Chloe Dani David Elena Emeka Emma Farah Felix Grace Hana Hugo Ines
    Ivan Jamal Jin Jonas Kai Karin Lars Layla Leo Lin Lucia Malik Maria Mateo Maya Mei Mira Nadia Nia Noah Olga Omar Pablo
    Priya Rafael Rania Ravi Rosa Sami Sara Sofia Tariq Theo Uma Vera Wei Yara Yusuf Zoe
`)
const lastNames = list(`
    Abbott Adeyemi Alvarez Andersen Baker Bianchi Brennan Carter Castillo Chandra Dubois Eriksen Fischer Fontaine Garcia
    Haddad Hansen Hughes Ibrahim Ito Jensen Kaur Kim Kowalski Larsen Lopez Mahmoud Marsh Meyer Moreau Murphy Nakamura Novak
    O'Brien Okafor Park Patel Petrov Quinn Reyes Rossi Santos Schmidt Sato Silva Singh Sorensen Tanaka Turner Usman Varga
    Vogel Walsh Weber Wright Xu Yamamoto Young Zhang Zielinski
`)
const words = list(`
    alias aliquam amet animi aperiam architecto atque autem beatae blanditiis commodi consectetur consequatur corporis culpa
    cumque debitis delectus deleniti dicta dolor dolore dolorem doloribus ducimus eaque earum eius eligendi enim eos error
    esse est eveniet excepturi exercitationem expedita explicabo facere facilis fuga fugiat harum hic illo impedit incidunt
    inventore ipsa ipsam iste itaque iure labore laboriosam laudantium libero magnam magni maiores maxime minima minus modi
    molestiae mollitia nemo neque nesciunt nihil nisi nobis nostrum numquam obcaecati odio officia omnis optio pariatur
    perferendis perspiciatis placeat porro possimus praesentium provident quae quaerat quasi quibusdam quidem quisquam quod
    ratione recusandae reiciendis rem repellat repudiandae rerum saepe sapiente sequi similique sint soluta sunt suscipit
    tempora tempore tenetur totam ullam unde vel velit veniam veritatis vero vitae voluptas voluptate voluptatem voluptatibus
`)
const companyWords = list('Analytics Labs Systems Works Studio Partners Logistics Foods Energy Health')
const companySuffixes = Object.freeze(['Ltd', 'Inc', 'LLC', 'Group', 'and Sons', 'Co'])
const streets = list('Maple Oak Cedar Elm Willow Harbor Mill Station Park Lake Hill River')
const streetSuffixes = list('Street Avenue Road Lane Way Court Place')
const cities = list('Riverton Lakeside Fairview Brookfield Ashford Westbury Kingsport Millbrook Oakdale Clearwater')
const domains = list('example.com example.org example.net')
const crockford = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'

/** An argon2id hash of the text `password`, at the low cost tests use. `hash.check` reads its cost from the string. */
const passwordHash = '$argon2id$v=19$m=1024,t=1,p=1$RTg3XtgwwlX9l5TqG+/Eeg$ebCYaNSnOEvbIwuK/zWn04iOYdZ5TptvyOrV4hvRj+s' as PasswordHash

/** How far `past()` and `future()` reach: a duration, or years (`'1 year'`, counted as 365 days). */
export type Within = DurationInput | `${number} year` | `${number} years`

/** How many fresh draws `fake.unique` makes before it numbers a text value. */
const draws = 10
/** How many draws `fake.unique` makes for a value that cannot be numbered (a number, a pick) before giving up. */
const attempts = 10_000

/** Thrown when `fake.unique` cannot find an unused value. */
export class FakeExhaustedError extends MimarError {
    constructor(method: string) {
        super(
            'E_FAKE_EXHAUSTED',
            `fake.unique.${method}() found no unused value in ${attempts} draws: the values it can make are used up. Widen the range, or drop unique.`,
        )
    }
}

function hashSeed(text: string): number {
    let hash = 0x811c9dc5
    for (let index = 0; index < text.length; index++) {
        hash ^= text.charCodeAt(index)
        hash = Math.imul(hash, 0x01000193)
    }
    return hash >>> 0
}

function lettersOnly(name: string): string {
    return name.toLowerCase().replace(/[^a-z0-9]/g, '')
}

function capitalized(text: string): string {
    return text.charAt(0).toUpperCase() + text.slice(1)
}

/** The generators `fake.unique` offers: each returns a value it has not returned before in this run. */
export interface UniqueFaker {
    name(): string
    firstName(): string
    lastName(): string
    email(): string
    username(): string
    word(): string
    slug(words?: number): string
    url(): string
    company(): string
    phone(): string
    number(min?: number, max?: number): number
    pick<T>(items: readonly T[]): T
    uuid(): string
    ulid(): string
}

/**
 * A fake data generator with a seedable source. Factories receive one as `fake`; a seeding run and each test share one
 * (seeded with FAKER_SEED when it is set), so `fake.unique` holds within the run.
 */
export class Faker {
    /** The seed: give it as FAKER_SEED to make the same values again. */
    readonly seed: number
    readonly #state: Uint32Array
    readonly #used = new Map<string, Set<unknown>>()
    /** Each generator, returning a value not returned before by the same generator in this run. */
    readonly unique: UniqueFaker

    constructor(seed?: number | string) {
        const numeric = typeof seed === 'string' && /^\d{1,9}$/.test(seed) ? Number(seed) : seed
        this.seed =
            numeric === undefined
                ? randomBytes(4).readUInt32LE(0)
                : typeof numeric === 'number' && Number.isInteger(numeric)
                  ? numeric >>> 0
                  : hashSeed(String(numeric))
        // splitmix32 fills xoshiro128**'s state from the seed.
        let mixed = this.seed
        const next = () => {
            mixed = (mixed + 0x9e3779b9) | 0
            let z = mixed
            z = Math.imul(z ^ (z >>> 16), 0x85ebca6b)
            z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35)
            return (z ^ (z >>> 16)) >>> 0
        }
        this.#state = new Uint32Array([next(), next(), next(), next()])
        const text = (method: string, make: () => string, numbered: (value: string, n: number) => string) => () =>
            this.#uniqueText(method, make, numbered)
        const spaced = (value: string, n: number) => `${value} ${n}`
        this.unique = Object.freeze({
            name: text('name', () => this.name(), spaced),
            firstName: text('firstName', () => this.firstName(), spaced),
            lastName: text('lastName', () => this.lastName(), spaced),
            email: text(
                'email',
                () => this.email(),
                (email, n) => email.replace('@', `.${n}@`),
            ),
            username: text(
                'username',
                () => this.username(),
                (name, n) => `${name}${n}`,
            ),
            word: text(
                'word',
                () => this.word(),
                (word, n) => `${word}${n}`,
            ),
            slug: (count?: number) =>
                this.#uniqueText(
                    'slug',
                    () => this.slug(count),
                    (slug, n) => `${slug}-${n}`,
                ),
            url: text(
                'url',
                () => this.url(),
                (url, n) => `${url}-${n}`,
            ),
            company: text('company', () => this.company(), spaced),
            phone: text(
                'phone',
                () => this.phone(),
                (phone, n) => `${phone} x${n}`,
            ),
            number: (min?: number, max?: number) => this.#uniqueValue('number', () => this.number(min, max)),
            pick: <T>(items: readonly T[]) => this.#uniqueValue('pick', () => this.pick(items)),
            uuid: () => this.#uniqueValue('uuid', () => this.uuid()),
            ulid: () => this.#uniqueValue('ulid', () => this.ulid()),
        })
    }

    #usedBy(method: string): Set<unknown> {
        let used = this.#used.get(method)
        if (used === undefined) {
            used = new Set()
            this.#used.set(method, used)
        }
        return used
    }

    #uniqueText(method: string, make: () => string, numbered: (value: string, n: number) => string): string {
        const used = this.#usedBy(method)
        let value = make()
        for (let draw = 1; used.has(value) && draw < draws; draw++) value = make()
        const drawn = value
        for (let n = 2; used.has(value); n++) value = numbered(drawn, n)
        used.add(value)
        return value
    }

    #uniqueValue<T>(method: string, make: () => T): T {
        const used = this.#usedBy(method)
        for (let draw = 0; draw < attempts; draw++) {
            const value = make()
            if (!used.has(value)) {
                used.add(value)
                return value
            }
        }
        throw new FakeExhaustedError(method)
    }

    /** The next 32 random bits (xoshiro128**). */
    #next(): number {
        const s = this.#state
        const result = Math.imul(rotate(Math.imul(s[1]!, 5), 7), 9) >>> 0
        const t = s[1]! << 9
        s[2]! ^= s[0]!
        s[3]! ^= s[1]!
        s[1]! ^= s[2]!
        s[0]! ^= s[3]!
        s[2]! ^= t
        s[3] = rotate(s[3]!, 11)
        return result
    }

    /** A float in [0, 1). */
    #float(): number {
        return ((this.#next() >>> 5) * 2 ** 26 + (this.#next() >>> 6)) / 2 ** 53
    }

    /** An integer in [min, max]. */
    #int(min: number, max: number): number {
        return min + Math.floor(this.#float() * (max - min + 1))
    }

    #from<T>(items: readonly T[]): T {
        return items[this.#int(0, items.length - 1)]!
    }

    firstName(): string {
        return this.#from(firstNames)
    }

    lastName(): string {
        return this.#from(lastNames)
    }

    /** `Grace Okafor`. */
    name(): string {
        return `${this.firstName()} ${this.lastName()}`
    }

    /** `grace.okafor@example.org`: always at a reserved example domain. */
    email(): string {
        return `${lettersOnly(this.firstName())}.${lettersOnly(this.lastName())}@${this.#from(domains)}`
    }

    /** `grace.okafor` or `grace42`. */
    username(): string {
        const first = lettersOnly(this.firstName())
        return this.#int(0, 1) === 0 ? `${first}.${lettersOnly(this.lastName())}` : `${first}${this.#int(1, 99)}`
    }

    word(): string {
        return this.#from(words)
    }

    /** `count` words, separated by spaces. */
    words(count = 3): string {
        return Array.from({ length: Math.max(1, count) }, () => this.word()).join(' ')
    }

    /** A sentence of `count` words, capitalized, with a full stop. */
    sentence(count = 6): string {
        return `${capitalized(this.words(count))}.`
    }

    /** A paragraph of `sentences` sentences of 4 to 12 words. */
    paragraph(sentences = 3): string {
        return Array.from({ length: Math.max(1, sentences) }, () => this.sentence(this.#int(4, 12))).join(' ')
    }

    /** `count` paragraphs, separated by blank lines. */
    paragraphs(count = 3): string {
        return Array.from({ length: Math.max(1, count) }, () => this.paragraph(this.#int(2, 5))).join('\n\n')
    }

    /** `count` words joined by hyphens: `dolor-sint-magni`. */
    slug(count = 3): string {
        return Array.from({ length: Math.max(1, count) }, () => this.word()).join('-')
    }

    /** `https://example.com/dolor-sint`. */
    url(): string {
        return `https://${this.#from(domains)}/${this.slug(2)}`
    }

    /** An integer from `min` to `max`, both included. */
    number(min = 0, max = 1000): number {
        if (!Number.isSafeInteger(min) || !Number.isSafeInteger(max) || min > max) {
            throw new MimarError(
                'E_INVALID_FAKE',
                `fake.number(min, max) takes two integers, min first: fake.number(1, 10), not (${min}, ${max}).`,
            )
        }
        return this.#int(min, max)
    }

    /** A decimal from `min` to `max` with `places` digits after the point, as a string (as decimal columns hold them). */
    decimal(min = 0, max = 1000, places = 2): string {
        if (!Number.isInteger(places) || places < 0 || places > 10 || !(min <= max)) {
            throw new MimarError(
                'E_INVALID_FAKE',
                `fake.decimal(min, max, places) takes min ≤ max and 0 to 10 places, not (${min}, ${max}, ${places}).`,
            )
        }
        const scale = 10 ** places
        const units = this.#int(Math.ceil(min * scale), Math.floor(max * scale))
        const negative = units < 0
        const digits = String(Math.abs(units)).padStart(places + 1, '0')
        const whole = places === 0 ? digits : `${digits.slice(0, -places)}.${digits.slice(-places)}`
        return negative ? `-${whole}` : whole
    }

    /** True `chance` percent of the time. */
    boolean(chance = 50): boolean {
        return this.#float() * 100 < chance
    }

    /** One of the items. */
    pick<T>(items: readonly T[]): T {
        if (!Array.isArray(items) || items.length === 0) {
            throw new MimarError('E_INVALID_FAKE', 'fake.pick() takes a non-empty array: fake.pick(["draft", "published"]).')
        }
        return this.#from(items)
    }

    /** The current instant: the application's clock inside a unit of work (so a frozen test clock holds). */
    now(): Temporal.Instant {
        return currentScope()?.app.clock.now() ?? Temporal.Now.instant()
    }

    /** An instant within `within` before now. */
    past(within: Within = '1 year'): Temporal.Instant {
        const now = this.now()
        return this.between(now.subtract({ milliseconds: span('past', within) }), now)
    }

    /** An instant within `within` after now. */
    future(within: Within = '1 year'): Temporal.Instant {
        const now = this.now()
        return this.between(now, now.add({ milliseconds: span('future', within) }))
    }

    /** A date within `within` before today, in the application's time zone: for a `column.date()`. */
    pastDate(within: Within = '1 year'): Temporal.PlainDate {
        return this.#date(this.past(within))
    }

    /** A date within `within` after today, in the application's time zone. */
    futureDate(within: Within = '1 year'): Temporal.PlainDate {
        return this.#date(this.future(within))
    }

    #date(instant: Temporal.Instant): Temporal.PlainDate {
        return instant.toZonedDateTimeISO(currentScope()?.app.timeZone ?? 'UTC').toPlainDate()
    }

    /** An instant from `from` to `to`, to the millisecond. */
    between(from: Temporal.Instant, to: Temporal.Instant): Temporal.Instant {
        const start = from.epochMilliseconds
        const end = to.epochMilliseconds
        if (end < start) throw new MimarError('E_INVALID_FAKE', 'fake.between(from, to) takes the earlier instant first.')
        return Temporal.Instant.fromEpochMilliseconds(start + Math.floor(this.#float() * (end - start + 1)))
    }

    /** A version 4 UUID, from the seeded source. */
    uuid(): string {
        const bytes = Array.from({ length: 16 }, () => this.#int(0, 255))
        bytes[6] = (bytes[6]! & 0x0f) | 0x40
        bytes[8] = (bytes[8]! & 0x3f) | 0x80
        const hex = bytes.map((byte) => byte.toString(16).padStart(2, '0')).join('')
        return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
    }

    /** A ULID: the current instant, then 80 random bits from the seeded source. */
    ulid(): string {
        let time = this.now().epochMilliseconds
        let head = ''
        for (let index = 0; index < 10; index++) {
            head = crockford[time % 32] + head
            time = Math.floor(time / 32)
        }
        let tail = ''
        for (let index = 0; index < 16; index++) tail += crockford[this.#int(0, 31)]
        return head + tail
    }

    /** The hash of the text `password`, made once: sign in as any fake user with `password`. */
    password(): PasswordHash {
        return passwordHash
    }

    /** A fictional phone number: `+1 (415) 555-0142`. */
    phone(): string {
        return `+1 (${this.#int(201, 989)}) 555-01${String(this.#int(0, 99)).padStart(2, '0')}`
    }

    /** `Okafor Labs Ltd`. */
    company(): string {
        return `${this.lastName()} ${this.#from(companyWords)} ${this.#from(companySuffixes)}`
    }

    /** `742 Cedar Lane, Fairview`. */
    address(): string {
        return `${this.#int(1, 999)} ${this.#from(streets)} ${this.#from(streetSuffixes)}, ${this.#from(cities)}`
    }
}

function rotate(value: number, by: number): number {
    return ((value << by) | (value >>> (32 - by))) >>> 0
}

function span(method: string, within: Within): number {
    if (typeof within === 'string') {
        const years = /^(\d+(?:\.\d+)?) years?$/.exec(within)
        if (years) return Number(years[1]) * 365 * 86_400_000
    }
    const milliseconds =
        within instanceof Temporal.Duration ? within.total({ unit: 'milliseconds' }) : parseDurationMilliseconds(String(within))
    if (milliseconds === null || !(milliseconds >= 0)) {
        throw new MimarError(
            'E_INVALID_FAKE',
            `fake.${method}() takes a span such as '1 year', '30 days' or '2h', not ${JSON.stringify(String(within))}.`,
        )
    }
    return milliseconds
}
