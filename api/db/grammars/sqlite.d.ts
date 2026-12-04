import type { IsolationLevel } from '../contract.ts';
import { BaseGrammar } from './grammar.ts';
export declare class SqliteGrammar extends BaseGrammar {
    readonly name = "sqlite";
    /** `begin immediate` takes the write lock at once, so two transactions never deadlock upgrading a read lock. SQLite is always serializable. */
    begin(_isolation?: IsolationLevel): readonly string[];
}
