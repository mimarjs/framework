import type { Config } from './sections.ts';
/** One setting: its path in the section, and the variables it is read from. */
export type SettingRow = readonly [key: string, variables?: string];
/** A framework section as `config:show` describes it. */
export interface SectionDescription {
    readonly name: keyof Config;
    /**
     * The settings, by their path in the section. An array's items are written `apps[0].id`. Several variables are
     * separated by commas, the first winning.
     */
    readonly settings: readonly SettingRow[];
}
/**
 * Every framework section: first the ten a new application ships, in the order of Laravel's config files (storage is
 * Laravel's filesystems, log its logging), then the rest.
 */
export declare const sectionDescriptions: readonly SectionDescription[];
/** Variables read only to check others: APP_DEBUG_FORCE lets APP_DEBUG be true in production. */
export declare const checkingVariables: readonly string[];
export declare function sectionDescription(name: string): SectionDescription | undefined;
/** The variables a setting is read from, in the order they are tried. */
export declare function settingVariables(row: SettingRow): string[];
/** `connections.default.url`, `apps[0].id`: a path into a section, written as `config:show` writes it. */
export declare function settingPath(parent: string, key: string | number): string;
/**
 * A section's values as `[path, value]` pairs, in order. A setting the table describes is one pair whatever its value
 * holds (`log.channelLevels`); objects elsewhere are walked, and so are arrays of objects (`apps[0].id`). Other
 * arrays, durations and empty objects are values.
 */
export declare function settingEntries(value: unknown, settings?: readonly SettingRow[]): [path: string, value: unknown][];
/** `20 seconds`, `2 hours`, `400 days`: a duration in its largest whole unit. */
export declare function formatDuration(duration: Temporal.Duration): string;
