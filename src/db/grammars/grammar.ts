// The base of the three SQL grammars. A grammar owns everything that differs between databases: placeholders,
// identifier quoting, transaction statements and, with the query builder, the compilation of each clause.
import type { Grammar, IsolationLevel } from '../contract.ts'

export abstract class BaseGrammar implements Grammar {
    abstract readonly name: string

    placeholder(_index: number): string {
        return '?'
    }

    quoteIdentifier(name: string): string {
        return `"${name.replaceAll('"', '""')}"`
    }

    begin(isolation?: IsolationLevel): readonly string[] {
        return isolation === undefined ? ['begin'] : [`begin transaction isolation level ${isolation}`]
    }

    savepoint(name: string): string {
        return `savepoint ${this.quoteIdentifier(name)}`
    }

    releaseSavepoint(name: string): string {
        return `release savepoint ${this.quoteIdentifier(name)}`
    }

    rollbackToSavepoint(name: string): string {
        return `rollback to savepoint ${this.quoteIdentifier(name)}`
    }
}
