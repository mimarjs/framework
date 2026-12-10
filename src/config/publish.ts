// The file `mimar config:publish` writes into config/: a copy of the section's file in stubs/config, which sets every
// setting from its variable and default, as frameworkConfig() does. A test keeps each file equal to frameworkConfig().
import { readFileSync } from 'node:fs'
import type { Config } from './sections.ts'

/** The package's stubs/config folder: two levels up from this module, in src/config and in dist/config alike. */
const stubs = new URL('../../stubs/config/', import.meta.url)

/** The text of `config/<section>.ts`. */
export function publishedConfig(section: keyof Config): string {
    return readFileSync(new URL(`${section}.ts`, stubs), 'utf8')
}
