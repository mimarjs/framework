import type { TransportRequest, TransportResponse } from './transport.ts';
/** A response the fake answers with: `http.response({ login: 'octocat' })`, `http.response('Not found', 404)`. */
export declare class FakeResponse {
    readonly status: number;
    readonly headers: Readonly<Record<string, string>>;
    readonly body: Uint8Array;
    constructor(body?: unknown, status?: number, headers?: Readonly<Record<string, string>>);
}
/** An answer that fails as an unreachable host does: the request rejects with `ConnectionError`. */
export declare class FailedConnection {
    readonly message: string;
    constructor(message?: string);
}
/** One answer for a faked request. */
export type FakeAnswer = FakeResponse | FailedConnection;
/**
 * Answers in turn: `http.sequence([http.response({}, 500), http.response({ id: 'ch_1' })])`. Once it runs out, a
 * request fails the test, unless `whenEmpty` gives the answer for every later request.
 */
export declare class ResponseSequence {
    #private;
    constructor(answers: readonly FakeAnswer[], options?: {
        readonly whenEmpty?: FakeAnswer;
    });
    /** Whether every answer has been given. */
    get isEmpty(): boolean;
    /** The next answer. */
    next(request: RecordedRequest): FakeAnswer;
}
/** What a route of `http.fake()` answers with: a response, a failed connection, a sequence, or a function of the request. */
export type FakeRoute = FakeAnswer | ResponseSequence | ((request: RecordedRequest) => FakeAnswer | Promise<FakeAnswer>);
/** Routes by URL pattern. `*` matches anything, and a pattern may match the end of a URL: `'api.github.com/users/*'`. */
export type FakeRoutes = Readonly<Record<string, FakeRoute>>;
/** Adds routes to a fake: what `http.fake(routes)` calls. */
export declare const addRoutes: unique symbol;
/** Answers one attempt instead of the network. */
export declare const answerRequest: unique symbol;
/** A request the fake received: what the assertions and route functions see. */
export declare class RecordedRequest {
    #private;
    readonly method: string;
    /** The full URL, query string included. */
    readonly url: string;
    readonly headers: Headers;
    /** The body as it would have been sent. */
    readonly body: Uint8Array;
    constructor(method: string, url: string, headers: Headers, body: Uint8Array, fields: FormData | URLSearchParams | null);
    /** Whether the request has the header `name`, with exactly `value` when one is given. */
    hasHeader(name: string, value?: string): boolean;
    /** The body as text. */
    text(): string;
    /** The body parsed as JSON. */
    json<T = unknown>(): T;
    /**
     * The fields the request sent: a JSON object's properties, or a form's or multipart body's text fields. A field
     * sent more than once is an array.
     */
    data(): Record<string, unknown>;
    /** Whether a multipart body attached a file under `field`, named `filename` when one is given. */
    hasFile(field: string, filename?: string): boolean;
}
/** The fake of one application: `const outgoing = http.fake({ 'api.github.com/*': http.response({ login: 'octocat' }) })`. */
export declare class HttpFake {
    #private;
    /** Makes a request that no route matches fail the test, instead of getting an empty 200 response. */
    preventStrayRequests(): this;
    /** Adds routes after the ones given so far. The first pattern that matches a request answers it. */
    [addRoutes](routes: FakeRoutes): void;
    /** Every request the fake received (that matches `predicate`), in order, each retry included. */
    sent(predicate?: (request: RecordedRequest) => boolean): RecordedRequest[];
    /** Fails unless a request matching `predicate` was sent. */
    assertSent(predicate: (request: RecordedRequest) => boolean): void;
    /** Fails when a request matching `predicate` was sent. */
    assertNotSent(predicate: (request: RecordedRequest) => boolean): void;
    /** Fails unless exactly `count` requests were sent. */
    assertSentCount(count: number): void;
    /** Fails when any request was sent. */
    assertNothingSent(): void;
    /** Answers one attempt: what the client sends instead of using the network. */
    [answerRequest](request: TransportRequest): Promise<TransportResponse>;
}
