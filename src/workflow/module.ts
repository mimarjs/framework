// `workflow`: the workflow helpers. `workflow.createTables()` makes the `database` store's tables in a migration;
// `workflow.find(id)` reads a run with its steps; `workflow.resume(token, value)` gives a value to the run that waits
// for the token, and `workflow.resumeUrl()` / `workflow.webhookUrl()` make signed URLs that do it; `workflow.cancel(id)`
// cancels a run, `workflow.retry(id)` makes a failed run go on, and `workflow.list()` lists runs; `workflow.fake()`
// records starts instead of starting runs, in tests. Also the handler of the route those URLs point at.
import { HttpError } from '../errors/index.ts'
import { type HttpRequest, type HttpResponse, InvalidSignatureError, json } from '../http/index.ts'
import { currentApplication } from '../scope/index.ts'
import { decodePlainData } from '../support/index.ts'
import { createWorkflowTables } from './database.ts'
import type { WorkflowFake } from './fake.ts'
import { type Resumed, type ResumeUrlOptions, type RunInfo, type RunSummary, WorkflowManager } from './manager.ts'
import type { RunFilter } from './store.ts'
import type { Token, TokenLike } from './token.ts'
import type { AnyWorkflow } from './workflow.ts'

function manager(helper: string): WorkflowManager {
    return currentApplication(helper).resolve(WorkflowManager)
}

export const workflow = Object.freeze({
    /**
     * Makes the tables of the `database` store (`workflow_runs`, `workflow_steps`, `workflow_attributes`,
     * `workflow_waits`, `workflow_resumes`) on DB_WORKFLOW_CONNECTION, or on the migration's connection. Call it in a
     * migration.
     */
    createTables: (): Promise<void> => createWorkflowTables(),
    /** The run with this id, with its steps, or null. */
    find: (id: string): Promise<RunInfo | null> => manager('workflow.find()').find(id),
    /**
     * Gives `value` to the run that owns the token: `'delivered'` when it waits for it (its advance is queued),
     * `'buffered'` when it keeps it for a later wait, `'not-found'` when no unfinished run owns the token (nothing is
     * kept), `'pending'` inside a database transaction (the resume happens when it commits).
     */
    resume: <T>(token: Token<T> | string, value: NoInfer<T>): Promise<Resumed> => manager('workflow.resume()').resume(token, value),
    /**
     * A signed URL that resumes the token with `value` when it is requested: for an "Approve" link in an email. Inside a
     * workflow it is bound to the run that makes it; `{ run }` names another, and `{ run: null }` any run. Its route
     * answers 202, 404 when the run it is bound to does not own the token (for an unbound URL, when no unfinished run
     * does), and 403 when the signature is wrong or has expired.
     */
    resumeUrl: <T>(token: Token<T> | string, value: NoInfer<T>, options?: ResumeUrlOptions): string =>
        manager('workflow.resumeUrl()').resumeUrl(token, value, options),
    /** A signed URL that resumes the token with the JSON body POSTed to it, for a service that calls back; bound as resumeUrl() is. */
    webhookUrl: (token: TokenLike<unknown>, options?: ResumeUrlOptions): string =>
        manager('workflow.webhookUrl()').webhookUrl(token, options),
    /** The unfinished run that waits for the token now, or null. */
    waitingFor: (token: TokenLike<unknown>): Promise<RunInfo | null> => manager('workflow.waitingFor()').waitingFor(token),
    /**
     * Cancels an unfinished run with an optional reason: no further step starts, and the run gives up its unique key and
     * its tokens. False when the run does not exist or has ended.
     */
    cancel: (id: string, options?: { readonly reason?: string }): Promise<boolean> => manager('workflow.cancel()').cancel(id, options),
    /**
     * Makes a failed run go on from the step that failed, keeping the steps it passed; its next advance is queued. False
     * when the run does not exist or has not failed.
     */
    retry: (id: string): Promise<boolean> => manager('workflow.retry()').retry(id),
    /** The runs with this status, workflow name and attributes, newest first: at most 100 unless `limit` says more. */
    list: (filter?: RunFilter): Promise<RunSummary[]> => manager('workflow.list()').list(filter),
    /**
     * Records the runs the application starts instead of starting them, for the rest of the test: `const started =
     * workflow.fake()`, or `workflow.fake([OnboardUser])` to catch only some. A faked start saves nothing and runs nothing.
     */
    fake: (only?: readonly AnyWorkflow[]): WorkflowFake => manager('workflow.fake()').fake(only),
})

/**
 * GET and POST /_workflow/resume: the route of signed resume and webhook URLs. A resume URL carries its value; a webhook
 * URL resumes with the JSON body, or null when there is none.
 */
export async function resumeRequest(request: HttpRequest<unknown>): Promise<HttpResponse<null>> {
    const token = request.url.searchParams.get('workflow_token')
    if (token === null || !request.hasValidSignature()) throw new InvalidSignatureError()
    const carried = request.url.searchParams.get('workflow_value')
    let value: unknown = null
    if (carried !== null) {
        value = decodePlainData(carried)
    } else {
        const body = await request.text()
        if (body.trim() !== '') {
            try {
                value = JSON.parse(body)
            } catch {
                throw new HttpError(400, 'The request body is not JSON.', {}, 'E_INVALID_JSON')
            }
        }
    }
    // A URL made for one run resumes it only while it owns the token.
    const run = request.url.searchParams.get('workflow_run')
    const resumed = await manager('the workflow resume route').resume(token, value, run === null ? {} : { run })
    return json({ resumed }, resumed === 'not-found' ? 404 : 202)
}
