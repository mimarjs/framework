// The fake data generator: the same seed gives the same values, each generator stays in its range and format, and
// `fake.unique` numbers a text value once its draws are used up, or gives up on one it cannot number.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { FakeExhaustedError, Faker } from '../../src/factory/index.ts'
import { Hasher, Password } from '../../src/hash/index.ts'
import { openScope } from '../../src/scope/index.ts'
import { TestClock } from '../../src/time/index.ts'

const sample = (fake: Faker) => [
    fake.name(),
    fake.email(),
    fake.username(),
    fake.sentence(),
    fake.slug(),
    fake.number(1, 6),
    fake.decimal(0, 10),
    fake.boolean(),
    fake.uuid(),
    fake.pick(['a', 'b', 'c']),
    fake.phone(),
    fake.company(),
    fake.address(),
]

describe('fake', () => {
    test('the same seed gives the same values; a numeric FAKER_SEED is that number', () => {
        assert.deepEqual(sample(new Faker(42)), sample(new Faker(42)))
        assert.notDeepEqual(sample(new Faker(42)), sample(new Faker(43)))
        assert.deepEqual(sample(new Faker('42')), sample(new Faker(42)))
        assert.deepEqual(sample(new Faker('a phrase')), sample(new Faker('a phrase')))
        assert.equal(new Faker('42').seed, 42)
        const unseeded = new Faker()
        assert.deepEqual(sample(new Faker(unseeded.seed)), sample(unseeded), 'the seed it chose reproduces it')
    })

    test('each generator stays in its range and format', () => {
        const fake = new Faker(1)
        for (let draw = 0; draw < 500; draw++) {
            const number = fake.number(-3, 3)
            assert.ok(Number.isInteger(number) && number >= -3 && number <= 3)
            assert.match(fake.decimal(-5, 5, 2), /^-?\d\.\d{2}$/)
            assert.match(fake.email(), /^[a-z]+\.[a-z]+@example\.(com|org|net)$/)
            assert.match(fake.uuid(), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
            assert.match(fake.ulid(), /^[0-9A-HJKMNP-TV-Z]{26}$/)
            assert.match(fake.phone(), /^\+1 \(\d{3}\) 555-01\d{2}$/)
            assert.match(fake.slug(2), /^[a-z]+-[a-z]+$/)
            assert.match(fake.sentence(3), /^[A-Z][a-z]+ [a-z]+ [a-z]+\.$/)
        }
        assert.equal(fake.decimal(1, 1, 0), '1')
        assert.equal(fake.words(4).split(' ').length, 4)
        assert.equal(fake.paragraphs(2).split('\n\n').length, 2)
        assert.equal(fake.boolean(0), false)
        assert.equal(fake.boolean(100), true)
        const ratio = Array.from({ length: 2000 }, () => fake.boolean(25)).filter(Boolean).length / 2000
        assert.ok(ratio > 0.2 && ratio < 0.3, `boolean(25) was true ${ratio * 100}% of the time`)
    })

    test('instants come from the application clock inside a unit of work', async () => {
        const clock = new TestClock()
        const frozen = Temporal.Instant.from('2026-12-10T09:30:00Z')
        clock.freeze(frozen)
        const handle = openScope(
            { environment: 'testing', clock, timeZone: 'UTC', resolve: () => undefined as never, report: () => {} },
            'test',
        )
        await handle.run(async () => {
            const fake = new Faker(5)
            assert.equal(fake.now().toString(), frozen.toString())
            for (let draw = 0; draw < 200; draw++) {
                const past = fake.past('1 year')
                assert.ok(Temporal.Instant.compare(past, frozen) <= 0)
                assert.ok(Temporal.Instant.compare(past, frozen.subtract({ hours: 365 * 24 })) >= 0)
                const soon = fake.future('2h')
                assert.ok(Temporal.Instant.compare(soon, frozen) >= 0)
                assert.ok(Temporal.Instant.compare(soon, frozen.add({ hours: 2 })) <= 0)
            }
            assert.equal(fake.ulid().slice(0, 10), new Faker(6).ulid().slice(0, 10), 'a ULID starts with the time')
        })
        await handle.finish()
    })

    test("pastDate() and futureDate() are dates in the application's time zone", async () => {
        const clock = new TestClock()
        clock.freeze(Temporal.Instant.from('2026-12-10T20:00:00Z'))
        const handle = openScope(
            { environment: 'testing', clock, timeZone: 'Asia/Tokyo', resolve: () => undefined as never, report: () => {} },
            'test',
        )
        await handle.run(async () => {
            const fake = new Faker(5)
            const today = Temporal.PlainDate.from('2026-12-11')
            assert.equal(fake.pastDate('0s').toString(), '2026-12-11')
            for (let draw = 0; draw < 200; draw++) {
                const due = fake.futureDate('30 days')
                assert.ok(Temporal.PlainDate.compare(due, today) >= 0)
                assert.ok(Temporal.PlainDate.compare(due, today.add({ days: 30 })) <= 0)
                const born = fake.pastDate('2 years')
                assert.ok(Temporal.PlainDate.compare(born, today) <= 0)
                assert.ok(Temporal.PlainDate.compare(born, today.subtract({ days: 730 })) >= 0)
            }
        })
        await handle.finish()
    })

    test('password() is a hash of the text "password" that hash.check accepts at any cost', async () => {
        const hashed = new Faker().password()
        assert.equal(await new Hasher('standard').check(new Password('password'), hashed), true)
        assert.equal(await new Hasher('low').check(new Password('secret'), hashed), false)
    })

    test('fake.unique numbers a text value once its draws are used up, and gives up on a value it cannot number', () => {
        const fake = new Faker(3)
        const names = Array.from({ length: 200 }, () => fake.unique.firstName())
        assert.equal(new Set(names).size, 200)
        assert.ok(
            names.some((name) => / \d+$/.test(name)),
            'past the 60 first names, values are numbered',
        )
        const emails = Array.from({ length: 50 }, () => fake.unique.email())
        assert.equal(new Set(emails).size, 50)
        const numbers = Array.from({ length: 6 }, () => fake.unique.number(1, 6))
        assert.deepEqual([...numbers].sort(), [1, 2, 3, 4, 5, 6])
        assert.throws(() => fake.unique.number(1, 6), FakeExhaustedError)
        assert.throws(() => fake.unique.number(1, 6), {
            message:
                'fake.unique.number() found no unused value in 10000 draws: the values it can make are used up. Widen the range, or drop unique.',
        })
        assert.notEqual(new Faker(3).unique.number(1, 6), undefined, 'each generator keeps its own run')
    })

    test('a value outside what a generator takes is refused with an example', () => {
        const fake = new Faker()
        assert.throws(() => fake.number(5, 1), {
            code: 'E_INVALID_FAKE',
            message: 'fake.number(min, max) takes two integers, min first: fake.number(1, 10), not (5, 1).',
        })
        assert.throws(() => fake.pick([]), { message: 'fake.pick() takes a non-empty array: fake.pick(["draft", "published"]).' })
        assert.throws(() => fake.past('a while' as never), {
            message: `fake.past() takes a span such as '1 year', '30 days' or '2h', not "a while".`,
        })
        assert.throws(() => fake.between(Temporal.Instant.from('2026-01-02T00:00:00Z'), Temporal.Instant.from('2026-01-01T00:00:00Z')))
    })
})
