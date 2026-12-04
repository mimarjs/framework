import { type Html } from './html.ts';
/** The hidden `_token` field every form posted without JavaScript needs. */
export declare function csrfField(): Html;
/**
 * The hidden `_method` field that makes a form's POST a PUT, PATCH or DELETE. For a multipart form, put
 * `?_method=PUT` in the form's action instead: the body is read after routing.
 */
export declare function methodField(method: 'PUT' | 'PATCH' | 'DELETE'): Html;
/** What an error page view receives (resources/views/errors/404.ts and friends). */
export interface ErrorPage {
    readonly status: number;
    /** The status text: Not Found, Page Expired, Server Error… */
    readonly title: string;
    /** The error's message; "Server Error" for a 5xx outside debug mode. */
    readonly message: string;
}
