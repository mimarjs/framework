import type { AddressInfo } from 'node:net';
import type { HttpKernel } from './kernel.ts';
export interface ServerOptions {
    host: string;
    port: number;
    /** Requests in flight get this long to finish when the server stops; after that they are answered 503 and closed. */
    shutdownTimeoutMs: number;
    /** Time to receive a request's headers. */
    headersTimeoutMs?: number;
    /** Time to receive a whole request. */
    requestTimeoutMs?: number;
    /** Largest request header section, in bytes. */
    maxHeaderSize?: number;
}
export declare class HttpServer {
    #private;
    constructor(kernel: HttpKernel, options: ServerOptions);
    /** Starts listening. Resolves with the address, once connections are accepted. */
    listen(): Promise<AddressInfo>;
    get listening(): boolean;
    /**
     * Stops accepting connections, closes idle keep-alive connections, waits for requests in flight (up to the shutdown
     * timeout), then closes whatever is left.
     */
    stop(): Promise<void>;
}
