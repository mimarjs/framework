/** The keys a request is signed with. */
export interface AwsCredentials {
    readonly accessKeyId: string;
    readonly secretAccessKey: string;
    /** The token of temporary credentials, sent as `x-amz-security-token`. */
    readonly sessionToken?: string | null;
}
export interface AwsRequest {
    readonly method: string;
    /** The full URL. Its path is signed as written: `..` and repeated slashes stay unless `normalizePath` is set. */
    readonly url: string;
    /** The headers to sign and send; a list for a header that repeats. `host` defaults to the URL's. */
    readonly headers?: Readonly<Record<string, string | readonly string[]>>;
    readonly body?: string | Uint8Array;
}
export interface AwsSigningOptions {
    /** The region the request goes to, such as `us-east-1`. */
    readonly region: string;
    /** The service's signing name, such as `sqs`, `s3` or `ses`. */
    readonly service: string;
    readonly credentials: AwsCredentials;
    /** When the request is signed. AWS refuses a signature more than five minutes from its own clock. */
    readonly at: Temporal.Instant;
    /** Sends the body's hash in `x-amz-content-sha256` and signs it, as S3 requires. */
    readonly signBody?: boolean;
    /** Signs the path with its `.` and `..` segments resolved and repeated slashes merged, as fetch sends it. S3 signs the path as written. Default true. */
    readonly normalizePath?: boolean;
}
export interface SignedAwsRequest {
    /** The headers to send: the request's own (but `host`, which fetch sets), `x-amz-date`, the token, the body hash and `authorization`. */
    readonly headers: Record<string, string>;
    readonly canonicalRequest: string;
    readonly stringToSign: string;
    readonly signature: string;
}
/** Percent-encodes every byte but the unreserved characters (`A-Z a-z 0-9 - . _ ~`), as SigV4 requires. */
export declare function awsEncode(value: string): string;
/** `20150830T123600Z`, the form `x-amz-date` takes. */
export declare function amzDate(at: Temporal.Instant): string;
/** The key that signs requests to `service` in `region` on `day` (YYYYMMDD). */
export declare function signingKey(secretAccessKey: string, day: string, region: string, service: string): Buffer;
/**
 * Signs a request: `fetch(request.url, { method, headers: signAwsRequest(request, options).headers, body })`.
 * Its result also holds the canonical request and the string to sign, for messages and tests.
 */
export declare function signAwsRequest(request: AwsRequest, options: AwsSigningOptions): SignedAwsRequest;
export interface AwsPresignOptions {
    readonly region: string;
    readonly service: string;
    readonly credentials: AwsCredentials;
    /** When the URL is signed: its lifetime counts from here. */
    readonly at: Temporal.Instant;
    /** How long the URL works, in seconds. S3 accepts at most 604800 (7 days). */
    readonly expires: number;
    /** As for signAwsRequest. S3 signs the path as written. Default true. */
    readonly normalizePath?: boolean;
}
/**
 * A URL that carries its own signature in the query (a presigned URL): anyone holding it can make this one request
 * until it expires. Headers given are signed, and the request must send them. The body is not signed.
 */
export declare function presignAwsUrl(request: {
    readonly method: string;
    readonly url: string;
    readonly headers?: Readonly<Record<string, string>>;
}, options: AwsPresignOptions): string;
