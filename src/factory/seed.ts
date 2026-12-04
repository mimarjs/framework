// Seeders: named functions that fill a database, exported from database/seeders/. `db:seed` runs the `database` seeder
// (or a named one) in one transaction; inside, `seed(other)` runs another seeder, at most once per run, so seeders can
// share one that several of them need.
import { db } from '../db/index.ts'
import { MimarError } from '../errors/index.ts'
import { scopeSlot } from '../scope/index.ts'

const seederBrand: unique symbol = Symbol.for('mimar.seeder')

/** A seeder: `defineSeeder('database', async () => { await users.count(10).create() })`. */
export interface Seeder {
    readonly [seederBrand]: true
    /** `database`, `demo-content`: what `db:seed <name>` takes. */
    readonly name: string
    run(): unknown
}

/** The seeders that ran in the current seeding run, in order. */
const runSlot = scopeSlot<string[]>('factory.seeded')

const namePattern = /^[a-z0-9][a-z0-9._:-]*$/i

/** Defines a seeder. Export it from a file in database/seeders/ so that `db:seed` finds it by name. */
export function defineSeeder(name: string, run: () => unknown): Seeder {
    if (typeof name !== 'string' || !namePattern.test(name)) {
        throw new MimarError(
            'E_INVALID_SEEDER',
            `defineSeeder() takes a name first, such as 'database' or 'demo-content' (letters, digits, ., :, - and _), not ${JSON.stringify(name)}.`,
        )
    }
    if (typeof run !== 'function')
        throw new MimarError('E_INVALID_SEEDER', `defineSeeder('${name}', …) takes the function that seeds second.`)
    return Object.freeze({ [seederBrand]: true as const, name, run })
}

/** Whether a value is a seeder. */
export function isSeeder(value: unknown): value is Seeder {
    return typeof value === 'object' && value !== null && (value as Partial<Seeder>)[seederBrand] === true
}

function checked(seeder: unknown, helper: string): Seeder {
    if (!isSeeder(seeder)) throw new MimarError('E_INVALID_SEEDER', `${helper} takes a seeder made by defineSeeder(name, run).`)
    return seeder
}

/**
 * Runs a seeder. Inside a seeding run it runs at most once: a seeder that already ran in this run is skipped. Outside
 * one it starts a run (without a transaction; `db:seed` adds one). Returns the names of the seeders that ran.
 */
export async function seed(seeder: Seeder): Promise<readonly string[]> {
    const target = checked(seeder, 'seed()')
    const ran = runSlot.get()
    if (ran !== undefined) {
        if (!ran.includes(target.name)) {
            ran.push(target.name)
            await target.run()
        }
        return ran
    }
    const started: string[] = []
    return runSlot.with(started, async () => {
        started.push(target.name)
        await target.run()
        return started
    })
}

/** Runs a seeder as `db:seed` does: in one transaction on the current connection. Returns the seeders that ran. */
export function runSeeder(seeder: Seeder): Promise<readonly string[]> {
    const target = checked(seeder, 'runSeeder()')
    return db.transaction(() => seed(target))
}
