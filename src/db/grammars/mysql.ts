// MySQL's grammar, and MariaDB's where it differs.
import type { IsolationLevel } from '../contract.ts'
import { BaseGrammar } from './grammar.ts'

export class MysqlGrammar extends BaseGrammar {
    readonly name: string = 'mysql'

    override quoteIdentifier(name: string): string {
        return `\`${name.replaceAll('`', '``')}\``
    }

    override begin(isolation?: IsolationLevel): readonly string[] {
        return isolation === undefined ? ['start transaction'] : [`set transaction isolation level ${isolation}`, 'start transaction']
    }
}

export class MariadbGrammar extends MysqlGrammar {
    override readonly name: string = 'mariadb'
}
