// The application's outgoing HTTP: which transport a request goes through, and the test's fake when one is installed.
// Clients hold no connection or fake of their own, so a client built once (in a service, at boot) is faked in every
// test that sends through it.
import { addRoutes, answerRequest, type FakeRoutes, HttpFake } from './fake.ts'
import { type AddressPolicy, publicAddressesOnly, safeTransport } from './safe.ts'
import { fetchTransport, type Transport } from './transport.ts'

/** The transport a request goes through: the fake's, the safe one or fetch. */
export const transportFor = Symbol('transportFor')
/** The addresses a safe client may reach. */
export const addressPolicy = Symbol('addressPolicy')
/** Replaces the safe transport, for the framework's own tests of DNS answers and redirects. */
export const useSafeTransport = Symbol('useSafeTransport')

/** Per application: the fake of `http.fake()` and the transports. */
export class HttpClientManager {
    readonly [addressPolicy]: AddressPolicy = publicAddressesOnly()
    #fake: HttpFake | null = null
    #safe: Transport | null = null

    /** The fake, once a test has installed one. */
    get faked(): HttpFake | null {
        return this.#fake
    }

    /** Installs the fake, or adds `routes` to the one already installed, and returns it. */
    fake(routes: FakeRoutes = {}): HttpFake {
        this.#fake ??= new HttpFake()
        this.#fake[addRoutes](routes)
        return this.#fake
    }

    /** The transport for a request: the fake's when there is one, else the safe one or fetch. */
    [transportFor](safe: boolean): Transport {
        const fake = this.#fake
        if (fake !== null) return (request) => fake[answerRequest](request)
        if (!safe) return fetchTransport
        this.#safe ??= safeTransport({ policy: this[addressPolicy] })
        return this.#safe
    }

    [useSafeTransport](transport: Transport): void {
        this.#safe = transport
    }
}
