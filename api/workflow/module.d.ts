import { type HttpRequest, type HttpResponse } from '../http/index.ts';
import type { WorkflowFake } from './fake.ts';
import { type Resumed, type ResumeUrlOptions, type RunInfo, type RunSummary } from './manager.ts';
import type { RunFilter } from './store.ts';
import type { Token, TokenLike } from './token.ts';
import type { AnyWorkflow } from './workflow.ts';
export declare const workflow: Readonly<{
    /**
     * Makes the tables of the `database` store (`workflow_runs`, `workflow_steps`, `workflow_attributes`,
     * `workflow_waits`, `workflow_resumes`) on DB_WORKFLOW_CONNECTION, or on the migration's connection. Call it in a
     * migration.
     */
    createTables: () => Promise<void>;
    /** The run with this id, with its steps, or null. */
    find: (id: string) => Promise<RunInfo | null>;
    /**
     * Gives `value` to the run that owns the token: `'delivered'` when it waits for it (its advance is queued),
     * `'buffered'` when it keeps it for a later wait, `'not-found'` when no unfinished run owns the token (nothing is
     * kept), `'pending'` inside a database transaction (the resume happens when it commits).
     */
    resume: <T>(token: Token<T> | string, value: NoInfer<T>) => Promise<Resumed>;
    /**
     * A signed URL that resumes the token with `value` when it is requested: for an "Approve" link in an email. Inside a
     * workflow it is bound to the run that makes it; `{ run }` names another, and `{ run: null }` any run. Its route
     * answers 202, 404 when the run it is bound to does not own the token (for an unbound URL, when no unfinished run
     * does), and 403 when the signature is wrong or has expired.
     */
    resumeUrl: <T>(token: Token<T> | string, value: NoInfer<T>, options?: ResumeUrlOptions) => string;
    /** A signed URL that resumes the token with the JSON body POSTed to it, for a service that calls back; bound as resumeUrl() is. */
    webhookUrl: (token: TokenLike<unknown>, options?: ResumeUrlOptions) => string;
    /** The unfinished run that waits for the token now, or null. */
    waitingFor: (token: TokenLike<unknown>) => Promise<RunInfo | null>;
    /**
     * Cancels an unfinished run with an optional reason: no further step starts, and the run gives up its unique key and
     * its tokens. False when the run does not exist or has ended.
     */
    cancel: (id: string, options?: {
        readonly reason?: string;
    }) => Promise<boolean>;
    /**
     * Makes a failed run go on from the step that failed, keeping the steps it passed; its next advance is queued. False
     * when the run does not exist or has not failed.
     */
    retry: (id: string) => Promise<boolean>;
    /** The runs with this status, workflow name and attributes, newest first: at most 100 unless `limit` says more. */
    list: (filter?: RunFilter) => Promise<RunSummary[]>;
    /**
     * Records the runs the application starts instead of starting them, for the rest of the test: `const started =
     * workflow.fake()`, or `workflow.fake([OnboardUser])` to catch only some. A faked start saves nothing and runs nothing.
     */
    fake: (only?: readonly AnyWorkflow[]) => WorkflowFake;
}>;
/**
 * GET and POST /_workflow/resume: the route of signed resume and webhook URLs. A resume URL carries its value; a webhook
 * URL resumes with the JSON body, or null when there is none.
 */
export declare function resumeRequest(request: HttpRequest<unknown>): Promise<HttpResponse<null>>;
