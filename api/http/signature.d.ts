import { HttpError } from '../errors/index.ts';
/** A signed URL whose signature is missing, wrong or expired: 403. */
export declare class InvalidSignatureError extends HttpError {
    constructor();
}
/** Adds `signature` (and `expires`, in seconds since the epoch, when given) to a URL. */
export declare function signUrl(url: URL, expires?: Temporal.Instant): URL;
/** Whether a URL carries a valid signature that has not expired. */
export declare function verifySignedUrl(url: URL): boolean;
