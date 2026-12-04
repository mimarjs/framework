import type { Grammar, IsolationLevel } from '../contract.ts';
export declare abstract class BaseGrammar implements Grammar {
    abstract readonly name: string;
    placeholder(_index: number): string;
    quoteIdentifier(name: string): string;
    begin(isolation?: IsolationLevel): readonly string[];
    savepoint(name: string): string;
    releaseSavepoint(name: string): string;
    rollbackToSavepoint(name: string): string;
}
