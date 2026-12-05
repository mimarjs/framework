import { type Handler, type HttpRequest } from '../http/index.ts';
import { type AuthUser } from './auth.ts';
/** The page a verification link opens: its route takes the user's id and the hash of the address. */
export type VerificationPage = Handler<{
    id: string;
    hash: string;
}>;
/** The signed verification link for `user`, valid for AUTH_VERIFY_EXPIRES: for an application that sends its own mail. */
declare function url(user: object, page: VerificationPage): string;
/**
 * Mails `user` a signed link to `page`, valid for AUTH_VERIFY_EXPIRES. Sends nothing when the address is verified
 * already, or when a link went to the same address less than a minute ago. Resolves whether it sent one.
 */
declare function send(user: object, page: VerificationPage): Promise<boolean>;
/**
 * Checks the link the signed-in user opened and marks their address verified; returns the user. A guest is sent to sign
 * in, and back to the link after. An altered or expired link is InvalidSignatureError; a link for another user or an
 * earlier address is InvalidVerificationLinkError (both 403). Opening a link again changes nothing.
 */
declare function verify(request: HttpRequest<{
    id: string;
    hash: string;
}>): Promise<AuthUser>;
/** Email verification links: send one, build one, check one. */
export declare const verification: Readonly<{
    send: typeof send;
    url: typeof url;
    verify: typeof verify;
}>;
export {};
