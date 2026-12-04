import { assertType } from '../../src/support/index.ts'
import { db } from '../../src/db/db.ts'
import { sql } from '../../src/db/sql.ts'

export async function raw(id: number, input: string) {
    assertType<{ id: number }[]>(await db.select<{ id: number }>(sql`select id from posts where id = ${id}`))
    assertType<{ total: number } | null>(await db.selectOne<{ total: number }>(sql`select count(*) as total from posts`))
    assertType<number>(await db.execute(sql`delete from posts where id = ${id}`))
    // @ts-expect-error — a string is not a query: values must go through the sql tag
    await db.select(`select * from posts where title = ${input}`)
    // @ts-expect-error — sql.raw() takes a literal, never a variable
    sql.raw(input)
    sql.raw('now()')
    const order = await db.transaction(async () => ({ id }))
    assertType<{ id: number }>(order)
    // @ts-expect-error — the isolation levels are a closed set
    await db.transaction(async () => {}, { isolation: 'snapshot' })
}

interface Order {
    id: number
    total: number
}

export async function builder(input: string) {
    assertType<Record<string, unknown>[]>(await db.table('orders').where('total', '>', 100).get())
    assertType<Order[]>(await db.table<Order>('orders').latest().get())
    assertType<Order | null>(await db.table<Order>('orders').first())
    assertType<Order>(await db.table<Order>('orders').firstOrFail())
    assertType<number>(await db.table('orders').count())
    assertType<boolean>(await db.table('orders').exists())
    assertType<string[]>(await db.table('orders').pluck<string>('reference'))
    assertType<number>(await db.table('orders').where('id', 1).update({ total: 0 }))
    // A clause keeps the builder's row type, through groups and scopes.
    const large = (query: ReturnType<typeof db.table<Order>>) => query.where('total', '>', 100)
    assertType<Order[]>(
        await db
            .table<Order>('orders')
            .where((query) => query.where('id', 1).orWhere('id', 2))
            .scope(large)
            .get(),
    )
    // @ts-expect-error — the operators are a closed set
    db.table('orders').where('total', '=>', 100)
    // @ts-expect-error — whereRaw takes a sql`…` fragment, never a string
    db.table('orders').whereRaw(`total > ${input}`)
    // @ts-expect-error — the direction is asc or desc
    db.table('orders').orderBy('total', 'up')
    // @ts-expect-error — the terminals return promises; a builder is not an array
    db.table('orders').where('id', 1).length
}
