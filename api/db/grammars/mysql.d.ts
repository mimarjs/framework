import type { IsolationLevel } from '../contract.ts';
import { BaseGrammar } from './grammar.ts';
export declare class MysqlGrammar extends BaseGrammar {
    readonly name: string;
    quoteIdentifier(name: string): string;
    begin(isolation?: IsolationLevel): readonly string[];
}
export declare class MariadbGrammar extends MysqlGrammar {
    readonly name: string;
}
