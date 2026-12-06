/**
 * Types an application declares once, by augmenting this interface in bootstrap/app.ts:
 *
 *     declare module 'mimarjs' {
 *         interface Register {
 *             user: User
 *         }
 *     }
 *
 * `user` types `auth.user()` and the user policies receive.
 */
export interface Register {
}
