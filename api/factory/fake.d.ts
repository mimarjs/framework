import { MimarError } from '../errors/index.ts';
import type { PasswordHash } from '../hash/index.ts';
import { type DurationInput } from '../support/index.ts';
/** How far `past()` and `future()` reach: a duration, or years (`'1 year'`, counted as 365 days). */
export type Within = DurationInput | `${number} year` | `${number} years`;
/** Thrown when `fake.unique` cannot find an unused value. */
export declare class FakeExhaustedError extends MimarError {
    constructor(method: string);
}
/** The generators `fake.unique` offers: each returns a value it has not returned before in this run. */
export interface UniqueFaker {
    name(): string;
    firstName(): string;
    lastName(): string;
    email(): string;
    username(): string;
    word(): string;
    slug(words?: number): string;
    url(): string;
    company(): string;
    phone(): string;
    number(min?: number, max?: number): number;
    pick<T>(items: readonly T[]): T;
    uuid(): string;
    ulid(): string;
}
/**
 * A fake data generator with a seedable source. Factories receive one as `fake`; a seeding run and each test share one
 * (seeded with FAKER_SEED when it is set), so `fake.unique` holds within the run.
 */
export declare class Faker {
    #private;
    /** The seed: give it as FAKER_SEED to make the same values again. */
    readonly seed: number;
    /** Each generator, returning a value not returned before by the same generator in this run. */
    readonly unique: UniqueFaker;
    constructor(seed?: number | string);
    firstName(): string;
    lastName(): string;
    /** `Grace Okafor`. */
    name(): string;
    /** `grace.okafor@example.org`: always at a reserved example domain. */
    email(): string;
    /** `grace.okafor` or `grace42`. */
    username(): string;
    word(): string;
    /** `count` words, separated by spaces. */
    words(count?: number): string;
    /** A sentence of `count` words, capitalized, with a full stop. */
    sentence(count?: number): string;
    /** A paragraph of `sentences` sentences of 4 to 12 words. */
    paragraph(sentences?: number): string;
    /** `count` paragraphs, separated by blank lines. */
    paragraphs(count?: number): string;
    /** `count` words joined by hyphens: `dolor-sint-magni`. */
    slug(count?: number): string;
    /** `https://example.com/dolor-sint`. */
    url(): string;
    /** An integer from `min` to `max`, both included. */
    number(min?: number, max?: number): number;
    /** A decimal from `min` to `max` with `places` digits after the point, as a string (as decimal columns hold them). */
    decimal(min?: number, max?: number, places?: number): string;
    /** True `chance` percent of the time. */
    boolean(chance?: number): boolean;
    /** One of the items. */
    pick<T>(items: readonly T[]): T;
    /** The current instant: the application's clock inside a unit of work (so a frozen test clock holds). */
    now(): Temporal.Instant;
    /** An instant within `within` before now. */
    past(within?: Within): Temporal.Instant;
    /** An instant within `within` after now. */
    future(within?: Within): Temporal.Instant;
    /** A date within `within` before today, in the application's time zone: for a `column.date()`. */
    pastDate(within?: Within): Temporal.PlainDate;
    /** A date within `within` after today, in the application's time zone. */
    futureDate(within?: Within): Temporal.PlainDate;
    /** An instant from `from` to `to`, to the millisecond. */
    between(from: Temporal.Instant, to: Temporal.Instant): Temporal.Instant;
    /** A version 4 UUID, from the seeded source. */
    uuid(): string;
    /** A ULID: the current instant, then 80 random bits from the seeded source. */
    ulid(): string;
    /** The hash of the text `password`, made once: sign in as any fake user with `password`. */
    password(): PasswordHash;
    /** A fictional phone number: `+1 (415) 555-0142`. */
    phone(): string;
    /** `Okafor Labs Ltd`. */
    company(): string;
    /** `742 Cedar Lane, Fairview`. */
    address(): string;
}
