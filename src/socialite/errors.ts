// The errors of a social login: a callback that belongs to no sign-in of this session, a user who declined, and a
// provider that failed. The first two are the visitor's to see; a provider's failure is reported, its reason logged.
import { HttpError, MimarError } from '../errors/index.ts'

/**
 * Thrown by `user()` when the callback does not belong to a sign-in this session started: a callback URL opened again,
 * one from another browser, or one whose session expired. 403.
 */
export class InvalidStateError extends HttpError {
    constructor() {
        super(403, 'This sign-in has expired or was started elsewhere. Please try again.', {}, 'E_SOCIALITE_INVALID_STATE')
    }
}

/** Thrown by `user()` when the user declined at the provider. 403; most applications send them back to the login page. */
export class AccessDeniedError extends HttpError {
    /** The provider the user declined at. */
    readonly provider: string

    constructor(provider: string) {
        super(403, 'The sign-in was cancelled.', {}, 'E_SOCIALITE_ACCESS_DENIED')
        this.provider = provider
    }
}

/**
 * Thrown when a provider fails: it cannot be reached, refuses the token exchange, or answers with something that does
 * not check out. 502 and reported; the message, which says why, goes to the log and not to the visitor.
 */
export class ProviderError extends MimarError {
    /** The provider that failed. */
    readonly provider: string

    constructor(provider: string, message: string, options: { cause?: unknown } = {}) {
        super('E_SOCIALITE_PROVIDER', message, { status: 502, context: { provider }, cause: options.cause })
        this.provider = provider
    }
}
