// PostgreSQL's grammar.
import { BaseGrammar } from './grammar.ts'

export class PgsqlGrammar extends BaseGrammar {
    readonly name = 'pgsql'

    override placeholder(index: number): string {
        return `$${index + 1}`
    }
}
