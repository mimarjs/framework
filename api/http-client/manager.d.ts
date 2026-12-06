import { type FakeRoutes, HttpFake } from './fake.ts';
import { type AddressPolicy } from './safe.ts';
import { type Transport } from './transport.ts';
/** The transport a request goes through: the fake's, the safe one or fetch. */
export declare const transportFor: unique symbol;
/** The addresses a safe client may reach. */
export declare const addressPolicy: unique symbol;
/** Replaces the safe transport, for the framework's own tests of DNS answers and redirects. */
export declare const useSafeTransport: unique symbol;
/** Per application: the fake of `http.fake()` and the transports. */
export declare class HttpClientManager {
    #private;
    readonly [addressPolicy]: AddressPolicy;
    /** The fake, once a test has installed one. */
    get faked(): HttpFake | null;
    /** Installs the fake, or adds `routes` to the one already installed, and returns it. */
    fake(routes?: FakeRoutes): HttpFake;
    /** The transport for a request: the fake's when there is one, else the safe one or fetch. */
    [transportFor](safe: boolean): Transport;
    [useSafeTransport](transport: Transport): void;
}
