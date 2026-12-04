import { type RuntimeModel } from './model.ts';
/** One difference between a model and its table. */
export interface Drift {
    /** `Post`. */
    readonly model: string;
    readonly table: string;
    /** The property, or null for the table itself. */
    readonly property: string | null;
    readonly message: string;
}
/** The differences between one model and its table on the current connection (or `connection`). */
export declare function compareModel(model: RuntimeModel, connection?: string): Promise<Drift[]>;
/** The differences between each model and its table, in the models' order. */
export declare function compareModels(models: readonly RuntimeModel[], connection?: string): Promise<Drift[]>;
