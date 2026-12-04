import { assertType } from '../support/index.ts'
import { db } from './db.ts'
import { sql } from './sql.ts'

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
