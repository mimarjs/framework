declare const seederBrand: unique symbol;
/** A seeder: `defineSeeder('database', async () => { await users.count(10).create() })`. */
export interface Seeder {
    readonly [seederBrand]: true;
    /** `database`, `demo-content`: what `db:seed <name>` takes. */
    readonly name: string;
    run(): unknown;
}
/** Defines a seeder. Export it from a file in database/seeders/ so that `db:seed` finds it by name. */
export declare function defineSeeder(name: string, run: () => unknown): Seeder;
/** Whether a value is a seeder. */
export declare function isSeeder(value: unknown): value is Seeder;
/**
 * Runs a seeder. Inside a seeding run it runs at most once: a seeder that already ran in this run is skipped. Outside
 * one it starts a run (without a transaction; `db:seed` adds one). Returns the names of the seeders that ran.
 */
export declare function seed(seeder: Seeder): Promise<readonly string[]>;
/** Runs a seeder as `db:seed` does: in one transaction on the current connection. Returns the seeders that ran. */
export declare function runSeeder(seeder: Seeder): Promise<readonly string[]>;
export {};
