import { type CommandDefinition, type Flag } from '../console/index.ts';
/** Files a package copies into the application. */
export interface InstallFiles {
    /** A file or a folder of the package: an absolute path, or a `file:` URL (`new URL('../pages', import.meta.url)`). */
    readonly from: string | URL;
    /** Where it goes, relative to the application's root: `resources/js/pages/billing`. */
    readonly to: string;
}
export interface InstallCommandDefinition {
    /** The command's name, the package's name and `install`: `billing:install`. */
    readonly name: string;
    readonly description: string;
    readonly files: readonly InstallFiles[];
    /** A line printed once the files are written: what to do next. */
    readonly next?: string;
}
/**
 * Defines the command that copies a package's page sources into the application:
 *
 * ```ts
 * export const installBilling = defineInstallCommand({
 *     name: 'billing:install',
 *     description: 'Copy the billing pages into resources/js/pages/billing.',
 *     files: [{ from: new URL('../pages', import.meta.url), to: 'resources/js/pages/billing' }],
 * })
 * ```
 *
 * Add it in the package's provider with `app.add(installBilling)`. It refuses to replace a file unless given `--force`.
 */
export declare function defineInstallCommand(definition: InstallCommandDefinition): CommandDefinition<{}, {
    force: Flag<boolean>;
}>;
