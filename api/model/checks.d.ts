import { type RuntimeModel } from './model.ts';
/** A model and where it was found, for messages. */
export interface FoundModel {
    readonly model: RuntimeModel;
    /** `app/models/post.ts`. */
    readonly source: string;
}
/** Every problem with the models, in the order they were found. */
export declare function checkModels(found: readonly FoundModel[]): string[];
