import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { BindingNotFoundError, Container } from '../../src/container/container.ts'

class Stripe {
    readonly key: string
    constructor(key: string) {
        this.key = key
    }
}
abstract class Geocoder {
    abstract locate(address: string): string
}
class Mapbox extends Geocoder {
    locate(address: string) {
        return `mapbox:${address}`
    }
}
class Ledger {
    readonly stripe: Stripe
    constructor(stripe: Stripe) {
        this.stripe = stripe
    }
}

describe('container', () => {
    test('a singleton is built once, on first resolve', () => {
        const container = new Container()
        let built = 0
        container.singleton(Stripe, () => {
            built++
            return new Stripe('sk_test')
        })
        assert.equal(built, 0)
        assert.equal(container.resolve(Stripe), container.resolve(Stripe))
        assert.equal(built, 1)
    })

    test('bind builds on every resolve; instance stores a value', () => {
        const container = new Container()
        container.bind(Stripe, () => new Stripe('a'))
        assert.notEqual(container.resolve(Stripe), container.resolve(Stripe))
        const value = new Stripe('b')
        container.instance(Stripe, value)
        assert.equal(container.resolve(Stripe), value)
    })

    test('an abstract class is a contract with one binding behind it', () => {
        const container = new Container()
        container.singleton(Geocoder, () => new Mapbox())
        assert.equal(container.resolve(Geocoder).locate('x'), 'mapbox:x')
    })

    test('factories resolve their dependencies through the view', () => {
        const container = new Container()
        container.singleton(Stripe, () => new Stripe('sk'))
        container.singleton(Ledger, (app) => new Ledger(app.resolve(Stripe)))
        assert.equal(container.resolve(Ledger).stripe, container.resolve(Stripe))
    })

    test('registering again replaces the binding and forgets a built singleton', () => {
        const container = new Container()
        container.singleton(Stripe, () => new Stripe('first'))
        assert.equal(container.resolve(Stripe).key, 'first')
        container.singleton(Stripe, () => new Stripe('second'))
        assert.equal(container.resolve(Stripe).key, 'second')
    })

    test('swap returns the fake, typed as given', () => {
        class FakeStripe extends Stripe {
            charges: number[] = []
        }
        const container = new Container()
        container.singleton(Stripe, () => new Stripe('real'))
        const fake = container.swap(Stripe, new FakeStripe('fake'))
        assert.equal(container.resolve(Stripe), fake)
        assert.deepEqual(fake.charges, [])
    })

    test('an unregistered key names the fix and the registered services', () => {
        const container = new Container()
        container.singleton(Geocoder, () => new Mapbox())
        container.singleton(Ledger, () => new Ledger(new Stripe('x')), { internal: true })
        assert.throws(
            () => container.resolve(Stripe),
            (error: unknown) => {
                assert.ok(error instanceof BindingNotFoundError)
                assert.equal(
                    error.message,
                    "Stripe is not registered in the container. Bind it in a service provider's register(): app.singleton(Stripe, () => new Stripe(...)). Registered services: Geocoder.",
                )
                return true
            },
        )
        assert.throws(() => new Container().resolve(Stripe), { message: /No services are registered yet\.$/ })
    })

    test('a circle is reported with its path', () => {
        class A {}
        class B {}
        const container = new Container()
        container.singleton(A, (app) => {
            app.resolve(B)
            return new A()
        })
        container.singleton(B, (app) => {
            app.resolve(A)
            return new B()
        })
        assert.throws(() => container.resolve(A), {
            code: 'E_BINDING_CIRCLE',
            message: 'These services depend on each other in a circle: A → B → A.',
        })
    })

    test('a factory that returns a promise is refused, and a failed factory is not cached', () => {
        const container = new Container()
        container.singleton(Stripe, (() => Promise.resolve(new Stripe('x'))) as never)
        assert.throws(() => container.resolve(Stripe), {
            code: 'E_ASYNC_FACTORY',
            message:
                "The factory for Stripe returned a promise. Factories are synchronous: connect on first use, or do async work in a provider's boot().",
        })
        let attempts = 0
        container.singleton(Ledger, () => {
            attempts++
            if (attempts === 1) throw new Error('first try fails')
            return new Ledger(new Stripe('y'))
        })
        assert.throws(() => container.resolve(Ledger), /first try fails/)
        assert.equal(container.resolve(Ledger).stripe.key, 'y')
    })

    test('resolving while providers register is refused', () => {
        const container = new Container()
        container.singleton(Stripe, () => new Stripe('x'))
        container.registering = true
        assert.throws(() => container.resolve(Stripe), {
            code: 'E_RESOLVE_DURING_REGISTER',
            message: 'Stripe was resolved while providers are still registering. Resolve it inside a factory, or in boot().',
        })
        container.registering = false
        assert.equal(container.resolve(Stripe).key, 'x')
    })

    test('a string key is refused', () => {
        assert.throws(() => new Container().singleton('stripe' as never, () => 1), { code: 'E_INVALID_KEY' })
    })

    test('close() closes built services newest first and reports failures together', async () => {
        const closed: string[] = []
        class Pool {
            readonly name: string
            constructor(name: string) {
                this.name = name
            }
            async close() {
                closed.push(this.name)
                if (this.name === 'b') throw new Error('b failed')
            }
        }
        class A extends Pool {}
        class B extends Pool {}
        class Unbuilt extends Pool {}
        const container = new Container()
        container.singleton(A, () => new A('a'))
        container.singleton(B, () => new B('b'))
        container.singleton(Unbuilt, () => new Unbuilt('never'))
        container.resolve(A)
        container.resolve(B)
        await assert.rejects(container.close(), (error: unknown) => {
            assert.ok(error instanceof AggregateError)
            assert.equal(error.message, '1 service failed to close.')
            return true
        })
        assert.deepEqual(closed, ['b', 'a'])
    })
})
