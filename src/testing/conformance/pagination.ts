// The pagination conformance suite: `paginate()`, `simplePaginate()` and `cursorPaginate()` on model queries, against
// the database under test. The page comes from the options or from the current request; the cursor pages through ties
// and timestamps in both directions; the query counts are checked on `mimar:db.query`.
import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, test } from 'node:test'
import { databaseQueryChannel, db, type QueryEvent, sql } from '../../db/index.ts'
import { belongsTo, column, hasMany, InvalidPageError, Model } from '../../model/index.ts'
import { schema } from '../../schema/index.ts'
import { requestUrlSlot } from '../../scope/index.ts'
import { type ConformanceDatabase, type Harness, openHarness } from './harness.ts'

const tables = ['page_entries', 'page_authors'] as const

/** Runs the pagination conformance suite: `testPagination('postgres', { connection: { url } })`. */
export function testPagination(name: string, options: ConformanceDatabase): void {
    describe(`pagination: ${name}`, () => {
        class Author extends Model('page_authors', { id: column.id(), name: column.string() }) {
            override relations() {
                return { entries: hasMany(() => Entry) }
            }
        }

        class Entry extends Model('page_entries', {
            id: column.id(),
            authorId: column.foreignId(),
            title: column.string(),
            votes: column.integer(),
            publishedAt: column.timestamp().nullable(),
            secret: column.string().hidden(),
        }) {
            override relations() {
                return { author: belongsTo(() => Author) }
            }
        }

        let harness: Harness
        const unit = <T>(work: () => Promise<T>) => harness.unit(work)

        /** What `work` returns, and the statements it ran. */
        const counted = async <T>(work: () => Promise<T>): Promise<[T, number]> => {
            let count = 0
            const subscriber = { start: (_event: QueryEvent) => void count++ }
            databaseQueryChannel.subscribe(subscriber)
            try {
                return [await work(), count]
            } finally {
                databaseQueryChannel.unsubscribe(subscriber)
            }
        }

        const titles = (rows: readonly { title: string }[]) => rows.map((row) => row.title)
        const start = Temporal.Instant.from('2026-03-01T09:00:00Z')

        /** 23 entries: `E1`…`E23`, votes cycling 0–4 (so ties), published a minute apart except the last three. */
        const seed = async () => {
            const ada = await Author.create({ name: 'Ada' })
            const grace = await Author.create({ name: 'Grace' })
            const entries = []
            for (let index = 1; index <= 23; index++) {
                entries.push(
                    await Entry.create({
                        authorId: index % 3 === 0 ? grace.id : ada.id,
                        title: `E${index}`,
                        votes: index % 5,
                        publishedAt: index <= 20 ? start.add({ minutes: index }) : null,
                        secret: `s${index}`,
                    }),
                )
            }
            return { ada, grace, entries }
        }

        before(async () => {
            harness = await openHarness(options, 'pagination')
            await unit(async () => {
                for (const table of tables) await schema.dropIfExists(table)
                await schema.create('page_authors', (table) => {
                    table.id()
                    table.string('name')
                })
                await schema.create('page_entries', (table) => {
                    table.id()
                    table.foreignId('author_id')
                    table.string('title')
                    table.integer('votes')
                    table.timestamp('published_at').nullable()
                    table.string('secret')
                })
            })
        })

        beforeEach(async () => {
            await unit(async () => {
                for (const table of tables) await db.table(table).all().delete()
            })
        })

        after(async () => {
            await unit(async () => {
                for (const table of tables) await schema.dropIfExists(table)
            })
            assert.deepEqual(harness.reported, [])
            await harness.close()
        })

        test('paginate() counts the rows and reads one page: two queries', async () => {
            await unit(async () => {
                await seed()
                const [page, queries] = await counted(() => Entry.query().orderBy('id').paginate(5, { page: 2, path: '/entries' }))
                assert.equal(queries, 2)
                assert.deepEqual(titles(page.data), ['E6', 'E7', 'E8', 'E9', 'E10'])
                assert.ok(page.data[0] instanceof Entry)
                assert.equal(page.total, 23)
                assert.equal(page.lastPage, 5)
                assert.equal(page.from, 6)
                assert.equal(page.to, 10)
                assert.equal(page.nextPageUrl, '/entries?page=3')
                assert.equal(page.lastPageUrl, '/entries?page=5')
                const last = await Entry.query().orderBy('id').paginate(5, { page: 5, path: '/entries' })
                assert.deepEqual(titles(last.data), ['E21', 'E22', 'E23'])
                assert.equal(last.nextPageUrl, null)
            })
        })

        test('paginate() reads the page and the path from the request, and links keep the filters it is given', async () => {
            await unit(async () => {
                await seed()
                const page = await requestUrlSlot.with(new URL('http://localhost/entries?page=3&votes=2'), () =>
                    Entry.query()
                        .where('votes', '>=', 2)
                        .orderBy('id')
                        .paginate(4, { query: { votes: 2 } }),
                )
                assert.equal(page.currentPage, 3)
                assert.equal(page.total, 14)
                assert.deepEqual(titles(page.data), ['E14', 'E17', 'E18', 'E19'])
                assert.equal(page.path, '/entries')
                assert.equal(page.nextPageUrl, '/entries?votes=2&page=4')
                await assert.rejects(Entry.query().paginate(), {
                    code: 'E_INVALID_PAGE',
                    message:
                        "paginate() reads the page from the request's ?page=, and there is no request here. Pass it: paginate(15, { page: 2 }).",
                })
            })
        })

        test('a page past the last is empty, and still counts the rows', async () => {
            await unit(async () => {
                await seed()
                const [page, queries] = await counted(() => Entry.query().paginate(10, { page: 4 }))
                assert.equal(queries, 1, 'no rows to read past the total')
                assert.deepEqual(page.data, [])
                assert.equal(page.total, 23)
                assert.equal(page.from, null)
                assert.equal(page.prevPageUrl, '/?page=3')
            })
        })

        test('paginate() loads relationships with each page, and pages the rows of a relationship', async () => {
            await unit(async () => {
                const { grace } = await seed()
                const [page, queries] = await counted(() =>
                    grace.related('entries').with('author').orderBy('id', 'desc').paginate(3, { page: 1 }),
                )
                assert.equal(queries, 3)
                assert.equal(page.total, 7)
                assert.deepEqual(titles(page.data), ['E21', 'E18', 'E15'])
                assert.deepEqual(
                    page.data.map((entry) => entry.author.name),
                    ['Grace', 'Grace', 'Grace'],
                )
            })
        })

        test('paginate() counts the distinct rows of a distinct query', async () => {
            await unit(async () => {
                await seed()
                const page = await Entry.query().select('votes').distinct().orderBy('votes').paginate(2, { page: 2 })
                assert.equal(page.total, 5)
                assert.deepEqual(page.data, [{ votes: 2 }, { votes: 3 }])
            })
        })

        test('simplePaginate() reads one row more than a page, in one query, and counts nothing', async () => {
            await unit(async () => {
                await seed()
                const [page, queries] = await counted(() => Entry.query().orderBy('id').simplePaginate(10, { page: 2 }))
                assert.equal(queries, 1)
                assert.equal(page.data.length, 10)
                assert.equal(page.nextPageUrl, '/?page=3')
                assert.equal('total' in page.toJSON(), false)
                const last = await Entry.query().orderBy('id').simplePaginate(10, { page: 3 })
                assert.deepEqual(titles(last.data), ['E21', 'E22', 'E23'])
                assert.equal(last.nextPageUrl, null)
                const exact = await Entry.query().where('id', '<=', 20).orderBy('id').simplePaginate(10, { page: 2 })
                assert.equal(exact.nextPageUrl, null, 'a full last page has no next page')
            })
        })

        test('cursorPaginate() walks forward and back through ties, one query a page', async () => {
            await unit(async () => {
                const { entries } = await seed()
                const expected = [...entries].sort((a, b) => b.votes - a.votes || a.id - b.id).map((entry) => entry.title)
                const query = Entry.query().orderBy('votes', 'desc')
                const forward: string[][] = []
                let cursor: string | null = null
                let last: Awaited<ReturnType<typeof query.cursorPaginate>> | undefined
                for (let guard = 0; guard < 10; guard++) {
                    const [page, queries] = await counted(() => query.cursorPaginate(4, { cursor, path: '/feed' }))
                    assert.equal(queries, 1)
                    forward.push(titles(page.data))
                    assert.equal(page.prevCursor === null, guard === 0)
                    last = page
                    if (page.nextCursor === null) break
                    assert.equal(page.nextPageUrl, `/feed?cursor=${page.nextCursor}`)
                    cursor = page.nextCursor
                }
                assert.deepEqual(forward.flat(), expected)
                assert.deepEqual(
                    forward.map((page) => page.length),
                    [4, 4, 4, 4, 4, 3],
                )
                // And back from the last page, by the previous cursors: the same pages, in reverse.
                const backward: string[][] = []
                cursor = last?.prevCursor ?? null
                while (cursor !== null) {
                    const page = await query.cursorPaginate(4, { cursor })
                    backward.unshift(titles(page.data))
                    assert.notEqual(page.nextCursor, null)
                    cursor = page.prevCursor
                }
                assert.deepEqual(backward, forward.slice(0, -1))
            })
        })

        test('cursorPaginate() orders by the key without an order, and rows removed before the cursor do not shift the next page', async () => {
            await unit(async () => {
                await seed()
                const first = await Entry.query().cursorPaginate(5)
                assert.deepEqual(titles(first.data), ['E1', 'E2', 'E3', 'E4', 'E5'])
                await Entry.query().where('title', 'E2').delete()
                const second = await Entry.query().cursorPaginate(5, { cursor: first.nextCursor })
                assert.deepEqual(titles(second.data), ['E6', 'E7', 'E8', 'E9', 'E10'])
                const back = await Entry.query().cursorPaginate(5, { cursor: second.prevCursor })
                assert.deepEqual(titles(back.data), ['E1', 'E3', 'E4', 'E5'])
                assert.equal(back.prevCursor, null, 'the first page has no previous page')
            })
        })

        test('cursorPaginate() continues from timestamps, and the request gives the cursor', async () => {
            await unit(async () => {
                await seed()
                const query = Entry.query().whereNotNull('publishedAt').orderBy('publishedAt', 'desc')
                const first = await query.cursorPaginate(8)
                assert.deepEqual(titles(first.data), ['E20', 'E19', 'E18', 'E17', 'E16', 'E15', 'E14', 'E13'])
                const second = await requestUrlSlot.with(new URL(`http://localhost/feed?after=${first.nextCursor}`), () =>
                    query.cursorPaginate(8, { cursorName: 'after' }),
                )
                assert.deepEqual(titles(second.data), ['E12', 'E11', 'E10', 'E9', 'E8', 'E7', 'E6', 'E5'])
                assert.equal(second.path, '/feed')
                assert.match(second.nextPageUrl ?? '', /^\/feed\?after=/)
            })
        })

        test('an altered cursor, or one made for another order, starts from the first page', async () => {
            await unit(async () => {
                await seed()
                const first = await Entry.query().orderBy('votes').cursorPaginate(3)
                const next = first.nextCursor ?? ''
                const altered = `${next.slice(0, -2)}${next.endsWith('A') ? 'B' : 'A'}`
                assert.deepEqual(
                    titles((await Entry.query().orderBy('votes').cursorPaginate(3, { cursor: altered })).data),
                    titles(first.data),
                )
                const other = await Entry.query().orderBy('title').cursorPaginate(3, { cursor: next })
                assert.deepEqual(titles(other.data), ['E1', 'E10', 'E11'])
            })
        })

        test('cursorPaginate() needs orders by columns that the rows hold, without nulls', async () => {
            await unit(async () => {
                await seed()
                await assert.rejects(Entry.query().orderByRaw(sql`votes * 2`).cursorPaginate(), {
                    code: 'E_INVALID_PAGE',
                    message:
                        'cursorPaginate() continues from the last row by the values of the ordering columns, so it needs orderBy() on columns, not orderByRaw() or inRandomOrder().',
                })
                await assert.rejects(
                    Entry.query()
                        .orderBy('rank' as never)
                        .cursorPaginate(),
                    {
                        message:
                            "cursorPaginate() orders by rank, which is not a column of Entry. A cursor holds the values of the model's own columns.",
                    },
                )
                await assert.rejects(Entry.query().whereNull('publishedAt').orderBy('publishedAt').cursorPaginate(1), {
                    message:
                        "cursorPaginate() orders by publishedAt, and a row holds null there, which a cursor cannot continue from. Leave those rows out with whereNotNull('publishedAt'), or order by another column.",
                })
                await assert.rejects(Entry.query().select('title').orderBy('votes').cursorPaginate(1), {
                    message:
                        'cursorPaginate() orders by votes, and the rows do not have it. A query that selects columns must select votes too.',
                })
                await assert.rejects(Entry.query().paginate(0, { page: 1 }), InvalidPageError)
            })
        })

        test('a page as JSON is camelCase and leaves hidden columns out', async () => {
            await unit(async () => {
                await seed()
                const page = await Entry.query().orderBy('id').paginate(2, { page: 1, path: '/entries' })
                const json = JSON.parse(JSON.stringify(page)) as { data: Record<string, unknown>[]; currentPage: number; links: unknown[] }
                assert.equal(json.currentPage, 1)
                assert.deepEqual(Object.keys(json.data[0] ?? {}).sort(), ['authorId', 'id', 'publishedAt', 'title', 'votes'])
                assert.equal(json.data[0]?.publishedAt, '2026-03-01T09:01:00Z')
                assert.equal(json.links.length, 14)
                const cards = page.map((entry) => ({ heading: entry.title.toLowerCase() }))
                assert.deepEqual(cards.data, [{ heading: 'e1' }, { heading: 'e2' }])
                assert.equal(cards.total, 23)
            })
        })
    })
}
