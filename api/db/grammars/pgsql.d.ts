import { BaseGrammar } from './grammar.ts';
export declare class PgsqlGrammar extends BaseGrammar {
    readonly name = "pgsql";
    placeholder(index: number): string;
}
