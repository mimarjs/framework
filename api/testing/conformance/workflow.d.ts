import type { WorkflowStore } from '../../workflow/index.ts';
export interface WorkflowConformanceOptions {
    /** Runs each test's work where the store can reach what it needs, such as inside an application's scope. */
    scope?: <T>(work: () => Promise<T>) => Promise<T>;
}
/** Runs the workflow store conformance suite: `testWorkflowStore('dynamo', () => new DynamoWorkflowStore(…))`. */
export declare function testWorkflowStore(name: string, factory: () => WorkflowStore | Promise<WorkflowStore>, options?: WorkflowConformanceOptions): void;
