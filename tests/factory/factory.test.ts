// Factories without a database: what make() builds, and the mistakes a factory names when it is written or used. The
// rows they create, with their parents and children, are in the factories conformance suite.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { defineFactory, defineSeeder, FactoryRegistry, isFactory, isRootFactory, isSeeder } from '../../src/factory/index.ts'
import { belongsTo, belongsToMany, column, hasMany, Model } from '../../src/model/index.ts'

class Author extends Model('authors', { id: column.id(), name: column.string() }) {
    override relations() {
        return { books: hasMany(() => Book) }
    }
}

class Book extends Model('books', {
    id: column.id(),
    authorId: column.foreignId(),
    title: column.string(),
    pages: column.integer(),
}) {
    override relations() {
        return { author: belongsTo(() => Author), shelves: belongsToMany(() => Shelf) }
    }
}

class Shelf extends Model('shelves', { id: column.id(), name: column.string() }) {}

const authors = defineFactory(Author, (fake) => ({ name: fake.name() }))
const books = defineFactory(Book, (fake) => ({ title: fake.sentence(3), pages: fake.number(80, 600) }))

/** A factory with its methods untyped, to reach the run-time checks of calls the type checker refuses. */
const untyped = (factory: object) =>
    factory as unknown as Record<'for' | 'has' | 'attach' | 'count' | 'sequence' | 'recycle' | 'state', (...args: unknown[]) => unknown>

describe('factories', () => {
    test('make() builds the values in order (definition, states, sequence, given) without a database', () => {
        const made = books
            .state({ pages: 100 })
            .state((_fake, index) => ({ title: `Volume ${index + 1}` }))
            .sequence({ pages: 1 }, { pages: 2 })
            .count(3)
            .make({ authorId: 9 })
        assert.deepEqual(
            made.map(({ title, pages, authorId }) => ({ title, pages, authorId })),
            [
                { title: 'Volume 1', pages: 1, authorId: 9 },
                { title: 'Volume 2', pages: 2, authorId: 9 },
                { title: 'Volume 3', pages: 1, authorId: 9 },
            ],
        )
        const one = books.make()
        assert.equal(typeof one.title, 'string')
        assert.ok(one.pages >= 80 && one.pages <= 600)
        assert.equal('authorId' in one, false, 'make() makes no parent')
    })

    test('each method returns a new factory; the one defineFactory made is the root that registers', () => {
        const counted = books.count(2)
        assert.notEqual(counted, books)
        assert.equal(books.make().constructor, Object)
        assert.ok(isFactory(counted) && isRootFactory(books) && !isRootFactory(counted))
        assert.ok(!isFactory({}) && !isFactory(Book))
        const registry = new FactoryRegistry()
        assert.equal(registry.add(books, 'database/factories/book.ts books'), null)
        assert.equal(registry.add(books, 'database/factories/book.ts books'), null, 'the same factory twice is not a duplicate')
        assert.equal(registry.for(Book), books)
        assert.equal(registry.for(Author), undefined)
        const other = defineFactory(Book, (fake) => ({ title: fake.word(), pages: 1 }))
        assert.equal(
            registry.add(other, 'database/factories/novel.ts novels'),
            'Two factories are defined for Book:\n  database/factories/book.ts books\n  database/factories/novel.ts novels\nEach model has one, made by defineFactory(); derive the others from it with .state().',
        )
    })

    test('a relationship of the wrong kind, or a model that does not fit, is refused with the names there are', () => {
        assert.throws(() => untyped(books).for('shelves', authors), {
            code: 'E_FACTORY',
            message: 'for() takes the name of a belongsTo relationship of Book, not "shelves". They are: author.',
        })
        assert.throws(() => untyped(authors).for('books', books), {
            message: 'for() takes the name of a belongsTo relationship of Author, not "books". Author has none.',
        })
        assert.throws(() => untyped(books).for('author', books), { message: "for('author') takes a Author factory, not the book factory." })
        assert.throws(() => untyped(books).for('author', authors.count(2)), {
            message: "for('author') takes a factory of one parent: drop its count().",
        })
        assert.throws(() => untyped(books).for('author', { id: 1 }), { message: "for('author') takes a Author row or factory." })
        assert.throws(() => untyped(authors).has('books', authors), {
            message: "has('books') takes a Book factory: has('books', factory.count(3)).",
        })
        assert.throws(() => untyped(books).attach('shelves', [{ id: 1 }]), {
            message: "attach('shelves') takes Shelf rows or a Shelf factory.",
        })
        assert.throws(() => untyped(books).count(-1), { message: 'count() takes a whole number of rows, not -1.' })
        assert.throws(() => untyped(books).sequence(), {
            message: 'sequence() takes a function of the index, or the values to use in turn.',
        })
        assert.throws(() => untyped(books).recycle([{ id: 1 }]), {
            message: 'recycle() takes rows of models: recycle(user) or recycle(users).',
        })
        assert.throws(() => untyped(books).state(null), { message: 'state() returned null. It returns an object of column values.' })
    })

    test('defineFactory takes a model and a function; a definition that returns no object is named', () => {
        assert.throws(() => defineFactory({} as never, () => ({}) as never), {
            message: 'defineFactory() takes a model class first: defineFactory(Post, (fake) => ({ … })).',
        })
        assert.throws(() => defineFactory(Shelf, { name: 'x' } as never), {
            message: 'defineFactory(Shelf, …) takes a function of the generator: (fake) => ({ title: fake.sentence() }).',
        })
        const broken = defineFactory(Shelf, (() => []) as never)
        assert.throws(() => broken.make(), {
            message: "The Shelf factory's definition returned an array. It returns an object of column values.",
        })
    })

    test('defineSeeder checks its name and function', () => {
        const seeder = defineSeeder('demo-content', () => {})
        assert.ok(isSeeder(seeder) && !isSeeder({ name: 'x', run() {} }))
        assert.equal(seeder.name, 'demo-content')
        assert.throws(() => defineSeeder('has space', () => {}), {
            code: 'E_INVALID_SEEDER',
            message: `defineSeeder() takes a name first, such as 'database' or 'demo-content' (letters, digits, ., :, - and _), not "has space".`,
        })
        assert.throws(() => defineSeeder('database', 'x' as never), {
            message: "defineSeeder('database', …) takes the function that seeds second.",
        })
    })
})
