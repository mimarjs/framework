import type { Env } from '../env/index.ts';
import { type Draft, type Frozen } from '../support/index.ts';
import type { Config } from './sections.ts';
declare const sectionBrand: unique symbol;
declare const changeBrand: unique symbol;
/** A configuration section of the application's own (or a package's), read with `config(section)`. */
export interface ConfigSection<T> {
    readonly [sectionBrand]: true;
    readonly build: (env: Env) => T;
}
/** A change to one of the framework's sections, made by a file in `config/`. */
export interface ConfigChange<K extends keyof Config = keyof Config> {
    readonly [changeBrand]: true;
    readonly section: K;
    readonly change: (section: Draft<Config[K]>, env: Env) => void;
}
/**
 * In a `config/` file. With a function, defines a section of the application's own:
 * `export const services = defineConfig((env) => ({ stripe: { key: env.required('STRIPE_KEY') } }))`.
 * With a section name, changes a framework section: `export default defineConfig('server', (server, env) => { … })`.
 */
export declare function defineConfig<T extends object>(build: (env: Env) => T): ConfigSection<T>;
export declare function defineConfig<K extends keyof Config>(section: K, change: (section: Draft<Config[K]>, env: Env) => void): ConfigChange<K>;
export declare function isConfigSection(value: unknown): value is ConfigSection<unknown>;
export declare function isConfigChange(value: unknown): value is ConfigChange;
/** An application's configuration after boot: the framework's sections and its own, all frozen. */
export declare class ConfigRepository {
    #private;
    readonly framework: Frozen<Config>;
    constructor(framework: Config, sections: ReadonlyMap<ConfigSection<unknown>, unknown>);
    section<T>(section: ConfigSection<T>): Frozen<T>;
    get sectionCount(): number;
}
/** The framework's configuration, frozen and typed: `config().app.name`. */
export declare function config(): Frozen<Config>;
/** One of the application's own sections (or a package's): `config(services).stripe.key`. */
export declare function config<T>(section: ConfigSection<T>): Frozen<T>;
export {};
