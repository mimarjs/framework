import type { Config } from './sections.ts';
/** The text of `config/<section>.ts`. */
export declare function publishedConfig(section: keyof Config): string;
