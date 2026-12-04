// `config()`, `defineConfig()` and the repository that holds an application's configuration after boot.
import type { Env } from '../env/index.ts'
import { MimarError } from '../errors/index.ts'
import { scope } from '../scope/index.ts'
import { type Draft, deepFreeze, type Frozen } from '../support/index.ts'
import type { Config } from './sections.ts'

const sectionBrand = Symbol.for('mimar.config.section')
const changeBrand = Symbol.for('mimar.config.change')

/** A configuration section of the application's own (or a package's), read with `config(section)`. */
export interface ConfigSection<T> {
    readonly [sectionBrand]: true
    readonly build: (env: Env) => T
}

/** A change to one of the framework's sections, made by a file in `config/`. */
export interface ConfigChange<K extends keyof Config = keyof Config> {
    readonly [changeBrand]: true
    readonly section: K
    readonly change: (section: Draft<Config[K]>, env: Env) => void
}

/**
 * In a `config/` file. With a function, defines a section of the application's own:
 * `export const services = defineConfig((env) => ({ stripe: { key: env.required('STRIPE_KEY') } }))`.
 * With a section name, changes a framework section: `export default defineConfig('server', (server, env) => { … })`.
 */
export function defineConfig<T extends object>(build: (env: Env) => T): ConfigSection<T>
export function defineConfig<K extends keyof Config>(section: K, change: (section: Draft<Config[K]>, env: Env) => void): ConfigChange<K>
export function defineConfig(first: unknown, second?: unknown): ConfigSection<object> | ConfigChange {
    if (typeof first === 'function') return Object.freeze({ [sectionBrand]: true as const, build: first as (env: Env) => object })
    if (typeof first === 'string' && typeof second === 'function') {
        return Object.freeze({ [changeBrand]: true as const, section: first as keyof Config, change: second as ConfigChange['change'] })
    }
    throw new MimarError(
        'E_INVALID_CONFIG',
        "defineConfig() takes a function that builds a section, or a framework section's name and a function that changes it.",
    )
}

export function isConfigSection(value: unknown): value is ConfigSection<unknown> {
    return typeof value === 'object' && value !== null && sectionBrand in value
}

export function isConfigChange(value: unknown): value is ConfigChange {
    return typeof value === 'object' && value !== null && changeBrand in value
}

/** An application's configuration after boot: the framework's sections and its own, all frozen. */
export class ConfigRepository {
    readonly framework: Frozen<Config>
    readonly #sections: ReadonlyMap<ConfigSection<unknown>, unknown>

    constructor(framework: Config, sections: ReadonlyMap<ConfigSection<unknown>, unknown>) {
        this.framework = deepFreeze(framework)
        for (const value of sections.values()) deepFreeze(value)
        this.#sections = sections
    }

    section<T>(section: ConfigSection<T>): Frozen<T> {
        if (!this.#sections.has(section as ConfigSection<unknown>)) {
            throw new MimarError(
                'E_CONFIG_SECTION_NOT_REGISTERED',
                "This config section is not registered. Export it from a file in config/, or add it in a provider's config() hook.",
            )
        }
        return this.#sections.get(section as ConfigSection<unknown>) as Frozen<T>
    }

    get sectionCount(): number {
        return this.#sections.size
    }
}

/** The framework's configuration, frozen and typed: `config().app.name`. */
export function config(): Frozen<Config>
/** One of the application's own sections (or a package's): `config(services).stripe.key`. */
export function config<T>(section: ConfigSection<T>): Frozen<T>
export function config(section?: ConfigSection<unknown>): unknown {
    const repository = scope('config()').app.resolve(ConfigRepository)
    return section === undefined ? repository.framework : repository.section(section)
}
