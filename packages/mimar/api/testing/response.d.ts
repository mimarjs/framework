export declare class TestResponse {
    #private;
    readonly status: number;
    readonly headers: Headers;
    readonly text: string;
    constructor(request: string, status: number, headers: Headers, text: string);
    static from(request: string, response: Response): Promise<TestResponse>;
    /** The body parsed as JSON. */
    json<T = unknown>(): T;
    header(name: string): string | null;
    assertStatus(status: number): this;
    assertOk(): this;
    assertSuccessful(): this;
    assertCreated(): this;
    assertNoContent(): this;
    assertNotFound(): this;
    assertForbidden(): this;
    assertUnauthorized(): this;
    assertUnprocessable(): this;
    assertServerError(): this;
    /** A redirect, optionally to `to` (a path or URL). */
    assertRedirect(to?: string): this;
    assertHeader(name: string, value?: string): this;
    assertHeaderMissing(name: string): this;
    /** The JSON body contains `expected` (objects may have more keys; arrays must match in length and order). */
    assertJson(expected: unknown): this;
    /** The JSON body is exactly `expected`. */
    assertExactJson(expected: unknown): this;
    /** The value at a dotted path (`data.0.title`) equals `expected`. */
    assertJsonPath(path: string, expected: unknown): this;
    /** The body contains `text`. */
    assertSee(text: string): this;
    assertDontSee(text: string): this;
}
