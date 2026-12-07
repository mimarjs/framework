// The service container. Keys are classes (an abstract class is a contract), every binding is written out in a
// provider, and nothing is constructed automatically.
import { MimarError } from '../errors/index.ts'
import { formatList, type Key, keyName } from '../support/index.ts'

/** What a factory, a provider's `boot` and application code use to read services. */
export interface Resolver {
    resolve<T>(key: Key<T>): T
    has(key: Key<unknown>): boolean
}

export type Factory<T, View extends Resolver = Resolver> = (app: View) => T

interface Binding {
    readonly lifetime: 'singleton' | 'bind' | 'instance'
    readonly factory?: Factory<unknown, never>
    readonly internal: boolean
    /** The provider whose register() made it, or null. */
    readonly provider: string | null
    built: boolean
    value?: unknown
}

export class BindingNotFoundError extends MimarError {
    constructor(key: Key<unknown>, registered: readonly string[]) {
        const name = keyName(key)
        super(
            'E_BINDING_NOT_FOUND',
            `${name} is not registered in the container. Bind it in a service provider's register(): app.singleton(${name}, () => new ${name}(...)). ${
                registered.length === 0 ? 'No services are registered yet.' : `Registered services: ${formatList([...registered].sort())}.`
            }`,
        )
    }
}

export interface BindingOptions {
    /** Framework managers are bound with internal keys: they are not listed in messages meant for the application. */
    internal?: boolean
}

/**
 * One container per application. `View` is what factories receive: the application itself, so a factory can read
 * configuration and resolve other services.
 */
export class Container<View extends Resolver = Resolver> implements Resolver {
    readonly #bindings = new Map<Key<unknown>, Binding>()
    readonly #building: Key<unknown>[] = []
    readonly #constructed: unknown[] = []
    #registering = false
    #provider: string | null = null
    #view: () => View

    constructor(view?: () => View) {
        this.#view = view ?? (() => this as unknown as View) // without a view, factories receive the container itself
    }

    /** Built the first time it is resolved, then shared for the life of the application. */
    singleton<T>(key: Key<T>, factory: Factory<NoInfer<T>, View>, options: BindingOptions = {}): void {
        this.#register(key, {
            lifetime: 'singleton',
            factory: factory as Factory<unknown, never>,
            internal: options.internal ?? false,
            provider: this.#provider,
            built: false,
        })
    }

    /** Built again on every resolve. */
    bind<T>(key: Key<T>, factory: Factory<NoInfer<T>, View>, options: BindingOptions = {}): void {
        this.#register(key, {
            lifetime: 'bind',
            factory: factory as Factory<unknown, never>,
            internal: options.internal ?? false,
            provider: this.#provider,
            built: false,
        })
    }

    /** A value that already exists. */
    instance<T>(key: Key<T>, value: NoInfer<T>, options: BindingOptions = {}): void {
        this.#register(key, { lifetime: 'instance', value, internal: options.internal ?? false, provider: this.#provider, built: true })
        this.#constructed.push(value)
    }

    /** Replaces a binding with a value, for tests. Returns the value, typed as given. */
    swap<T, F extends T>(key: Key<T>, fake: F): F {
        this.instance(key, fake)
        return fake
    }

    has(key: Key<unknown>): boolean {
        return this.#bindings.has(key)
    }

    resolve<T>(key: Key<T>): T {
        const name = keyName(key)
        if (this.#registering) {
            throw new MimarError(
                'E_RESOLVE_DURING_REGISTER',
                `${name} was resolved while providers are still registering. Resolve it inside a factory, or in boot().`,
            )
        }
        const binding = this.#bindings.get(key)
        if (binding === undefined) throw new BindingNotFoundError(key, this.registered())
        if (binding.lifetime !== 'bind' && binding.built) return binding.value as T

        if (this.#building.includes(key)) {
            const circle = [...this.#building.slice(this.#building.indexOf(key)), key].map(keyName)
            throw new MimarError('E_BINDING_CIRCLE', `These services depend on each other in a circle: ${circle.join(' → ')}.`)
        }
        this.#building.push(key)
        let value: unknown
        try {
            value = (binding.factory as Factory<unknown, View>)(this.#view())
        } finally {
            this.#building.pop()
        }
        if (value instanceof Promise) {
            value.catch(() => {}) // the promise is refused; do not let it become an unhandled rejection
            throw new MimarError(
                'E_ASYNC_FACTORY',
                `The factory for ${name} returned a promise. Factories are synchronous: connect on first use, or do async work in a provider's boot().`,
            )
        }
        if (binding.lifetime === 'singleton') {
            binding.value = value
            binding.built = true
            this.#constructed.push(value)
        }
        return value as T
    }

    /** The application's registered keys, by name, for messages and `mimar about`. */
    registered(): string[] {
        return [...this.#bindings].filter(([, binding]) => !binding.internal).map(([key]) => keyName(key))
    }

    /** Every binding with its lifetime and the provider that made it, for `mimar about`. */
    describe(): { name: string; lifetime: string; built: boolean; internal: boolean; provider: string | null }[] {
        return [...this.#bindings].map(([key, binding]) => ({
            name: keyName(key),
            lifetime: binding.lifetime,
            built: binding.built,
            internal: binding.internal,
            provider: binding.provider,
        }))
    }

    /** The provider whose register() runs: the bindings made meanwhile are recorded as its. The foundation sets it. */
    set provider(name: string | null) {
        this.#provider = name
    }

    /** While registering, nothing may be resolved. The foundation brackets the providers' register phase with this. */
    set registering(value: boolean) {
        this.#registering = value
    }

    /** Closes every built singleton and instance that has a `close()` method, newest first. */
    async close(): Promise<void> {
        const failures: unknown[] = []
        for (const value of [...this.#constructed].reverse()) {
            const close = (value as { close?: unknown } | null)?.close
            if (typeof close !== 'function') continue
            try {
                await close.call(value)
            } catch (error) {
                failures.push(error)
            }
        }
        this.#constructed.length = 0
        if (failures.length > 0)
            throw new AggregateError(failures, `${failures.length} service${failures.length === 1 ? '' : 's'} failed to close.`)
    }

    #register(key: Key<unknown>, binding: Binding): void {
        if (typeof key !== 'function') {
            throw new MimarError(
                'E_INVALID_KEY',
                'A container key must be a class (or an abstract class used as a contract), not a string or an object.',
            )
        }
        this.#bindings.set(key, binding)
    }
}
