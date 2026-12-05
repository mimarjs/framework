import type { CookieOptions } from '../http/index.ts';
import { HttpResponse } from '../http/index.ts';
import type { JsonValue } from '../support/index.ts';
export declare class InertiaResponse<Component extends string = string, Props extends object = object> extends HttpResponse<{
    readonly component: Component;
    readonly props: Props;
}> {
    #private;
    /** The page component, as the client resolves it: `Posts/Show`. */
    readonly component: Component;
    /** The page's own props, before the middleware resolves them. */
    readonly props: Props;
    constructor(component: Component, props: Props, base?: HttpResponse);
    cookie(name: string, value: string, options?: CookieOptions): InertiaResponse<Component, Props>;
    withoutCookie(name: string, options?: Pick<CookieOptions, 'path' | 'domain'>): InertiaResponse<Component, Props>;
    with(key: string, value: JsonValue): InertiaResponse<Component, Props>;
    withErrors(errors: Readonly<Record<string, string | readonly string[]>>, bag?: string): InertiaResponse<Component, Props>;
    withInput(except?: readonly string[]): InertiaResponse<Component, Props>;
    status(code: number): InertiaResponse<Component, Props>;
    header(name: string, value: string): InertiaResponse<Component, Props>;
    withHeaders(headers: Readonly<Record<string, string>>): InertiaResponse<Component, Props>;
    withoutHeader(name: string): InertiaResponse<Component, Props>;
}
