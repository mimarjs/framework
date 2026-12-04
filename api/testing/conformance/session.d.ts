import { type SessionStoreFactory } from '../../session/index.ts';
export interface SessionConformanceOptions {
    /**
     * Whether concurrent requests on one session keep each other's writes. True for drivers that store sessions on the
     * server; the cookie driver cannot (the browser keeps whichever cookie arrives last).
     */
    concurrent?: boolean;
}
/**
 * Runs the session conformance suite for a driver: `testSessionDriver('redis', (context) => new RedisSessionStore(…))`.
 * Pass 'cookie' to test the cookie driver.
 */
export declare function testSessionDriver(name: string, driver: SessionStoreFactory | 'cookie', options?: SessionConformanceOptions): void;
