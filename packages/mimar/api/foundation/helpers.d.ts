import type { Key } from '../support/index.ts';
import type { Application } from './application.ts';
/** The service bound to `key` in the current application: `resolve(Stripe)`. */
export declare function resolve<T>(key: Key<T>): T;
/** The current scope's application. */
export declare function application(): Application;
