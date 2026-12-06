import { type LiveListener, type ScrollMetadata } from './props.ts';
/** What the request asks for, read from its headers. */
export interface ResolveRequest {
    /** The component being rendered. */
    readonly component: string;
    /** The request came from the Inertia client (`X-Inertia`). */
    readonly isInertia: boolean;
    /** `X-Inertia-Partial-Component`: a partial reload when it names the component being rendered. */
    readonly partialComponent: string | null;
    /** `X-Inertia-Partial-Data`, or null for no filter. */
    readonly only: readonly string[] | null;
    /** `X-Inertia-Partial-Except`, or null for no filter. */
    readonly except: readonly string[] | null;
    /** `X-Inertia-Reset`: props the client replaces instead of merging. */
    readonly reset: readonly string[];
    /** `X-Inertia-Except-Once-Props`: once props the client already has. */
    readonly exceptOnce: readonly string[];
    /** `X-Inertia-Infinite-Scroll-Merge-Intent: prepend`: the client is loading the previous page. */
    readonly prependScroll: boolean;
    /** The time in epoch milliseconds, for once props that expire. */
    readonly now: number;
    /** Reports a deferred prop that failed and was rescued. */
    readonly report: (error: unknown, path: string) => void;
}
/** The page object's metadata, in the order the client's adapter writes it; empty entries are left out. */
export interface PageMetadata {
    sharedProps?: string[];
    mergeProps?: string[];
    prependProps?: string[];
    deepMergeProps?: string[];
    matchPropsOn?: string[];
    deferredProps?: Record<string, string[]>;
    rescuedProps?: string[];
    scrollProps?: Record<string, ScrollMetadata & {
        reset: boolean;
    }>;
    onceProps?: Record<string, {
        prop: string;
        expiresAt: number | null;
    }>;
    liveProps?: Record<string, {
        listeners: readonly LiveListener[];
        throttle?: number;
    }>;
}
export declare class PropsResolver {
    #private;
    constructor(request: ResolveRequest, currentCursor?: (name: string) => string | null);
    /** The props this response carries, and the page metadata. Page props replace shared ones of the same name. */
    resolve(shared: Readonly<Record<string, unknown>>, props: Readonly<Record<string, unknown>>): Promise<{
        props: Record<string, unknown>;
        metadata: PageMetadata;
    }>;
}
