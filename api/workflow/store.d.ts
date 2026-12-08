/** How far a run has come. */
export type RunStatus = 'pending' | 'running' | 'waiting' | 'completed' | 'failed' | 'cancelled';
/** The statuses of a run that has ended. */
export declare const endedStatuses: readonly RunStatus[];
/** What a journal entry records: a step, or a value the run read once and replays, such as `run.now()`. */
export type EntryKind = 'step' | 'sleep' | 'wait' | 'inbox' | 'now' | 'random' | 'uuid' | 'child';
/** A step that is still being tried, that returned, or that failed for good. */
export type EntryStatus = 'pending' | 'completed' | 'failed';
/** A run's searchable labels. */
export type RunAttributes = Readonly<Record<string, string | number | boolean>>;
/** A run to save, which `create` receives. */
export interface NewRun {
    /** A ULID. */
    readonly id: string;
    /** The workflow's name. */
    readonly name: string;
    /** The input, as plain data text. */
    readonly input: string;
    /** The context values the run started with, as JSON, which every advance restores. */
    readonly context: string;
    /** The queue connection and queue of the run's advances. */
    readonly connection: string;
    readonly queue: string;
    readonly createdAt: Temporal.Instant;
    /** When the run may first advance. */
    readonly wakeAt: Temporal.Instant;
    readonly attributes: RunAttributes;
    /** A key no other unfinished run may hold, or null. */
    readonly unique: string | null;
    /** The tokens the run owns from its start, so that values resumed before it waits for them are kept for it. */
    readonly tokens: readonly string[];
}
/**
 * What `create` did: saved the run; found an unfinished run holding its unique key; or found an unfinished run that
 * owns one of its tokens. Only `saved` saves anything.
 */
export type Created = {
    readonly kind: 'saved';
} | {
    readonly kind: 'existing';
    readonly id: string;
} | {
    readonly kind: 'taken';
    readonly token: string;
    readonly owner: string;
};
/** A run as a store keeps it, without its journal. */
export interface RunRecord {
    readonly id: string;
    readonly name: string;
    readonly input: string;
    readonly context: string;
    readonly connection: string;
    readonly queue: string;
    readonly status: RunStatus;
    /** What the workflow returned, as plain data text, once it has completed. */
    readonly output: string | null;
    /** The error the run failed with, or the reason it was cancelled. */
    readonly error: string | null;
    /** When the run next has something to do; null when it has ended or only a resume moves it on. */
    readonly wakeAt: Temporal.Instant | null;
    /** How many times the run has been started, from 1: `retry` adds one. */
    readonly attempt: number;
    readonly createdAt: Temporal.Instant;
    readonly finishedAt: Temporal.Instant | null;
    readonly attributes: RunAttributes;
}
/** One entry of a run's journal. Its kind and name are unique within the run. */
export interface Entry {
    readonly kind: EntryKind;
    readonly name: string;
    readonly status: EntryStatus;
    /** Attempts so far. */
    readonly tries: number;
    /** The result, as plain data text, once completed. */
    readonly output: string | null;
    /** The last attempt's error. */
    readonly error: string | null;
    /** When a pending step is tried again. */
    readonly wakeAt: Temporal.Instant | null;
    readonly startedAt: Temporal.Instant;
    readonly finishedAt: Temporal.Instant | null;
}
/** What `claim` found. */
export type Claim = 
/** The caller holds the run's lease; the run is now `running`. Entries come in the order the run first reached them. */
{
    readonly kind: 'claimed';
    readonly run: RunRecord;
    readonly entries: readonly Entry[];
    readonly lease: string;
}
/** Another advance holds the lease. */
 | {
    readonly kind: 'held';
}
/** No run has the id, or it has ended. */
 | {
    readonly kind: 'ended';
};
/** How an advance ended, which `release` saves. */
export type Outcome = 
/** The run waits: to try a step again, for a time, or (with a null wake time) for a resume. */
{
    readonly kind: 'waiting';
    readonly wakeAt: Temporal.Instant | null;
} | {
    readonly kind: 'completed';
    readonly output: string;
} | {
    readonly kind: 'failed';
    readonly error: string;
};
/** What `release` did: saved the outcome, with the run's wake time, or found the lease lost and saved nothing. */
export type Released = {
    readonly kind: 'released';
    readonly wakeAt: Temporal.Instant | null;
} | {
    readonly kind: 'lost';
};
/** What `wait` found. */
export type Waited = 
/** The value has arrived, as plain data text. */
{
    readonly kind: 'value';
    readonly value: string;
}
/** The run owns the token and waits for the value. */
 | {
    readonly kind: 'waiting';
}
/** Another unfinished run owns the token. */
 | {
    readonly kind: 'taken';
    readonly owner: string;
}
/** The run is not `running` under the lease; nothing changed. */
 | {
    readonly kind: 'lost';
};
/** What `resume` did with a value. */
export type Delivery = 
/** No unfinished run owns the token: the value was not kept. */
{
    readonly kind: 'not-found';
}
/** The run that owns the token keeps the value for a later read. */
 | {
    readonly kind: 'queued';
    readonly run: string;
}
/** The run that owns the token waits for this value, so it is due to advance. */
 | {
    readonly kind: 'due';
    readonly run: string;
};
/** Which runs `list` gives. */
export interface RunFilter {
    readonly status?: RunStatus;
    readonly name?: string;
    /** Runs with every one of these attributes. */
    readonly attributes?: RunAttributes;
    /** At most this many; default 100. */
    readonly limit?: number;
}
/** Where workflow runs are kept. */
export interface WorkflowStore {
    /**
     * Saves a new run as `pending`, owning its tokens. When `unique` is set and an unfinished run holds that key, saves
     * nothing and gives that run's id; when an unfinished run owns one of the tokens, saves nothing and gives the token
     * and its owner. Of two calls with one key, or with one token, only one saves its run.
     */
    create(run: NewRun): Promise<Created>;
    /**
     * Takes the run's lease for `lease` milliseconds, if it is free or has run out, marks the run `running`, and gives it
     * with its journal and a new lease token. Of two calls for one run, only one gets it. A run that has ended is
     * `ended`, whatever its lease.
     */
    claim(id: string, lease: number): Promise<Claim>;
    /**
     * Saves an entry, in place of the run's entry of the same kind and name. False, and nothing saved, when the run is not
     * `running` under `lease`.
     */
    record(id: string, lease: string, entry: Entry): Promise<boolean>;
    /**
     * Claims the token for the run, unless another unfinished run owns it, notes that the run waits for the token's value
     * numbered `number`, and gives that value if it has arrived. A run that gets its value no longer waits for the token,
     * but still owns it; a later `wait` for the same token replaces the number it waits for.
     */
    wait(id: string, lease: string, token: string, number: number): Promise<Waited>;
    /**
     * Notes that the run no longer waits for the token, because its wait timed out; the run still owns it. False when
     * the run is not `running` under `lease`.
     */
    stopWaiting(id: string, lease: string, token: string): Promise<boolean>;
    /**
     * Adds a value, as plain data text, to the end of the list the token's owner keeps for it. `due` when the owner
     * waits for this value: a run that is `waiting` is then due at `now`. Of two calls for one token, each value gets a
     * number of its own. With `run`, the value is added only when that run owns the token; otherwise `not-found`.
     */
    resume(token: string, value: string, now: Temporal.Instant, run?: string): Promise<Delivery>;
    /** The id of the unfinished run that owns the token and waits for a value of it now, or null. */
    waiting(token: string): Promise<string | null>;
    /** Replaces the run's attributes. False, and nothing saved, when the run is not `running` under `lease`. */
    setAttributes(id: string, lease: string, attributes: RunAttributes): Promise<boolean>;
    /** Extends the lease to `lease` milliseconds from now. False when the run is not `running` under `lease`. */
    renew(id: string, lease: string, duration: number): Promise<boolean>;
    /**
     * Saves how an advance ended, at `now`, and gives up the lease. A run that waits while a value it waits for has
     * arrived (a resume came during the advance) is due at `now`; the wake time saved is given back. A run that ends
     * gives up its unique key and its tokens; one that completes loses its values, one that fails keeps them for a
     * retry. Lost, and nothing saved, when the run is not `running` under `lease`.
     */
    release(id: string, lease: string, outcome: Outcome, now: Temporal.Instant): Promise<Released>;
    find(id: string): Promise<RunRecord | null>;
    /** The run's journal, in the order the run first reached each entry. */
    entries(id: string): Promise<readonly Entry[]>;
    /** The runs `filter` selects, newest first. */
    list(filter?: RunFilter): Promise<readonly RunRecord[]>;
    /**
     * Marks an unfinished run `cancelled` at `now` with the reason, ends its lease, and gives up its unique key, its
     * tokens and its values. False when the run does not exist or has ended.
     */
    cancel(id: string, reason: string | null, now: Temporal.Instant): Promise<boolean>;
    /**
     * Makes a failed run `pending` again, due at `now`, without its error and without its failed entries, so it goes on
     * from the step that failed. Its attempt goes up by one. False when the run has not failed.
     */
    retry(id: string, now: Temporal.Instant): Promise<boolean>;
    /**
     * The runs that should have advanced by `now` and have not: pending and waiting runs whose wake time has passed, and
     * running runs whose lease has run out.
     */
    overdue(now: Temporal.Instant): Promise<readonly RunRecord[]>;
    /** Deletes the runs that ended before `before`, with their journals and values; gives how many. */
    prune(before: Temporal.Instant): Promise<number>;
}
/** Builds a workflow store: `app.workflow().extend('dynamo', (context) => new DynamoWorkflowStore(…))`. */
export type WorkflowStoreFactory = (context: {
    readonly name: string;
}) => WorkflowStore;
/** Whether a run matches a filter's status, name and attributes. */
export declare function matchesFilter(run: RunRecord, filter: RunFilter): boolean;
/** The real time, in epoch milliseconds, which leases are measured on. */
export declare function leaseClock(): number;
/** Keeps runs in this process: lost when it stops. For tests, and applications without a database. */
export declare class MemoryWorkflowStore implements WorkflowStore {
    #private;
    create(run: NewRun): Promise<Created>;
    claim(id: string, lease: number): Promise<Claim>;
    record(id: string, lease: string, entry: Entry): Promise<boolean>;
    wait(id: string, lease: string, token: string, number: number): Promise<Waited>;
    stopWaiting(id: string, lease: string, token: string): Promise<boolean>;
    resume(token: string, value: string, now: Temporal.Instant, run?: string): Promise<Delivery>;
    waiting(token: string): Promise<string | null>;
    setAttributes(id: string, lease: string, attributes: RunAttributes): Promise<boolean>;
    renew(id: string, lease: string, duration: number): Promise<boolean>;
    release(id: string, lease: string, outcome: Outcome, now: Temporal.Instant): Promise<Released>;
    find(id: string): Promise<RunRecord | null>;
    entries(id: string): Promise<readonly Entry[]>;
    list(filter?: RunFilter): Promise<readonly RunRecord[]>;
    cancel(id: string, reason: string | null, now: Temporal.Instant): Promise<boolean>;
    retry(id: string, now: Temporal.Instant): Promise<boolean>;
    overdue(now: Temporal.Instant): Promise<readonly RunRecord[]>;
    prune(before: Temporal.Instant): Promise<number>;
}
