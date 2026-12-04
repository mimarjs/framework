// Type proofs for the container: a key's type flows to resolve; wrong values and async factories do not compile.
import { assertTrue, assertType, type Equal } from '../../src/support/index.ts'
import { Container } from '../../src/container/container.ts'

class Stripe {
    readonly key: string
    constructor(key: string) {
        this.key = key
    }
    charge(amount: number): number {
        return amount
    }
}
abstract class Geocoder {
    abstract locate(address: string): string
}
class Mapbox extends Geocoder {
    locate(address: string) {
        return address
    }
}

const container = new Container()
container.singleton(Stripe, () => new Stripe('sk'))
container.singleton(Geocoder, () => new Mapbox())
container.instance(Stripe, new Stripe('x'))

assertTrue<Equal<ReturnType<typeof container.resolve<Stripe>>, Stripe>>()
assertType<Geocoder>(container.resolve(Geocoder))
assertType<number>(container.resolve(Stripe).charge(1))

// @ts-expect-error — the factory must build the key's type
container.singleton(Stripe, () => new Mapbox())
// @ts-expect-error — a factory is synchronous
container.singleton(Stripe, async () => new Stripe('sk'))
// @ts-expect-error — an instance must be of the key's type
container.instance(Geocoder, new Stripe('x'))
// @ts-expect-error — keys are classes, not strings
container.resolve('stripe')

class FakeStripe extends Stripe {
    readonly charges: number[] = []
}
const fake = container.swap(Stripe, new FakeStripe('fake'))
assertType<readonly number[]>(fake.charges)
// @ts-expect-error — a fake must be the key's type
container.swap(Stripe, { charge: () => 1 })
