// @laravel/echo-react is an application's dependency, not the framework's: this declares what the guides use of it.
declare module '@laravel/echo-react' {
    import type Echo from 'laravel-echo'

    export function configureEcho(options: Record<string, unknown>): void
    export function echo(): Echo<'reverb'>
    export function useEcho<T = any>(channel: string, event: string | string[], callback: (payload: T) => void): void
    export function useEchoNotification<T = any>(channel: string, callback: (notification: T) => void, types?: string | string[]): void
    export function useEchoPresence<T = any>(channel: string, event: string | string[], callback: (payload: T) => void): void
}
