import { MimarError } from '../errors/index.ts';
import { type Key } from '../support/index.ts';
/** What a factory, a provider's `boot` and application code use to read services. */
export interface Resolver {
    resolve<T>(key: Key<T>): T;
    has(key: Key<unknown>): boolean;
}
export type Factory<T, View extends Resolver = Resolver> = (app: View) => T;
export declare class BindingNotFoundError extends MimarError {
    constructor(key: Key<unknown>, registered: readonly string[]);
}
export interface BindingOptions {
    /** Framework managers are bound with internal keys: they are not listed in messages meant for the application. */
    internal?: boolean;
}
/**
 * One container per application. `View` is what factories receive: the application itself, so a factory can read
 * configuration and resolve other services.
 */
export declare class Container<View extends Resolver = Resolver> implements Resolver {
    #private;
    constructor(view?: () => View);
    /** Built the first time it is resolved, then shared for the life of the application. */
    singleton<T>(key: Key<T>, factory: Factory<NoInfer<T>, View>, options?: BindingOptions): void;
    /** Built again on every resolve. */
    bind<T>(key: Key<T>, factory: Factory<NoInfer<T>, View>, options?: BindingOptions): void;
    /** A value that already exists. */
    instance<T>(key: Key<T>, value: NoInfer<T>, options?: BindingOptions): void;
    /** Replaces a binding with a value, for tests. Returns the value, typed as given. */
    swap<T, F extends T>(key: Key<T>, fake: F): F;
    has(key: Key<unknown>): boolean;
    resolve<T>(key: Key<T>): T;
    /** The application's registered keys, by name, for messages and `mimar about`. */
    registered(): string[];
    /** Every binding with its lifetime and the provider that made it, for `mimar about`. */
    describe(): {
        name: string;
        lifetime: string;
        built: boolean;
        internal: boolean;
        provider: string | null;
    }[];
    /** The provider whose register() runs: the bindings made meanwhile are recorded as its. The foundation sets it. */
    set provider(name: string | null);
    /** While registering, nothing may be resolved. The foundation brackets the providers' register phase with this. */
    set registering(value: boolean);
    /** Closes every built singleton and instance that has a `close()` method, newest first. */
    close(): Promise<void>;
}
