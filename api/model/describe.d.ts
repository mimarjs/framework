import { type RuntimeModel } from './model.ts';
import type { RelationKind } from './relations.ts';
export interface ColumnDescription {
    /** `publishedAt`. */
    readonly property: string;
    /** `published_at`. */
    readonly column: string;
    /** The declaration's kind, with its arguments: `string`, `enum(draft, published)`, `vector(1536)`. */
    readonly type: string;
    readonly nullable: boolean;
    /** The database fills the column when `create` leaves it out. */
    readonly default: boolean;
    readonly hidden: boolean;
    /** What the framework fills: `uuid`, `ulid`, `createdAt` or `updatedAt`. */
    readonly generated: string | null;
}
export interface RelationDescription {
    readonly name: string;
    readonly kind: RelationKind;
    /** The related model: `User`. */
    readonly related: string;
    /** The join, in table and column names: `posts.user_id = users.id`; for a through relationship, its path. */
    readonly keys: string;
}
export interface ModelDescription {
    readonly name: string;
    readonly table: string;
    readonly primaryKey: string;
    readonly columns: readonly ColumnDescription[];
    readonly relations: readonly RelationDescription[];
    /** The hooks the model declares, of `creating`, `updating` and `deleting`. */
    readonly hooks: readonly string[];
}
/** A model as model:show prints it. Its relationships are read as declared; the boot checks have validated them. */
export declare function describeModel(model: RuntimeModel): ModelDescription;
