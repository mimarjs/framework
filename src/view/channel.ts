// The `mimar:view.render` tracing channel. Pages rendered on the server publish on it, so a tracer sees how long each
// render takes and which failed.
import diagnostics from 'node:diagnostics_channel'

/** What `mimar:view.render` publishes for each render. */
export interface ViewRenderEvent {
    /** The view's name, or the page component's: `Posts/Show`. */
    readonly name: string
    /** What renders it: `inertia` for an Inertia page rendered on the server. */
    readonly renderer: 'inertia'
    /** Where: a render worker of this process, or Vite's development server. */
    readonly via: 'worker' | 'vite'
}

/** Traces every server render: subscribe with `diagnostics.tracingChannel('mimar:view.render')`. */
export const viewRenderChannel = diagnostics.tracingChannel<ViewRenderEvent>('mimar:view.render')
