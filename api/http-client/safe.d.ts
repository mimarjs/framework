import { type LookupAddress } from 'node:dns';
import type { Transport } from './transport.ts';
/** Resolves a host name to every address it has, as `dns.lookup(host, { all: true })` does. */
export type ResolveHost = (hostname: string) => Promise<readonly LookupAddress[]>;
/** What the safe transport may connect to. */
export interface AddressPolicy {
    /** Why `address` may not be reached, or null when it may. */
    refuse(address: string): string | null;
}
/** Refuses every address that is not on the public internet. */
export declare function publicAddressesOnly(): AddressPolicy;
/**
 * Checks what can be checked without resolving: the scheme, an IP address written as the host, and `localhost`.
 * `http.fake()` runs this for `http.safe()` requests, so a test can see a refusal without DNS.
 */
export declare function checkUrlWithoutResolving(url: URL, policy: AddressPolicy): void;
export interface SafeTransportOptions {
    readonly policy: AddressPolicy;
    readonly resolve?: ResolveHost;
    /** How long connecting may take. Default 10 seconds. */
    readonly connectTimeout?: number;
    /** How many redirects to follow. Default 10. */
    readonly maxRedirects?: number;
}
/** The safe transport. Every address it connects to has passed `policy`. */
export declare function safeTransport(options: SafeTransportOptions): Transport;
