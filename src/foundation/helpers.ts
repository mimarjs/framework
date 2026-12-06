// Helpers exported from `mimarjs` that read the current application from the scope.
import { currentApplication, scope } from '../scope/index.ts'
import type { Key } from '../support/index.ts'
import type { Application } from './application.ts'

/** The service bound to `key` in the current application: `resolve(Stripe)`. */
export function resolve<T>(key: Key<T>): T {
    return scope('resolve()').app.resolve(key)
}

/** The current scope's application. */
export function application(): Application {
    // Every scope is opened by an Application (the only implementation of ScopeApplication outside tests of the lower layers).
    return currentApplication('application()') as Application
}
