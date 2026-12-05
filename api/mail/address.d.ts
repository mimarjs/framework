import { MimarError } from '../errors/index.ts';
/** One recipient as the application gives it. */
export type AddressInput = string | {
    readonly address: string;
    readonly name?: string | null;
} | {
    readonly email: string;
    readonly name?: string | null;
};
/** One or more recipients. */
export type Recipients = AddressInput | readonly AddressInput[];
/** A checked address. */
export interface MailAddress {
    readonly address: string;
    readonly name: string | null;
}
/** Thrown when a recipient or sender is not an email address. Nothing has been sent. */
export declare class InvalidAddressError extends MimarError {
    constructor(message: string);
}
/** Checks one address; `role` names it in the error ("A recipient", "The sender"). */
export declare function checkAddress(input: unknown, role?: string): MailAddress;
/** Checks a recipient or a list of them. */
export declare function checkRecipients(input: Recipients, role?: string): MailAddress[];
/** `Ada Lovelace <ada@example.com>`, or the bare address. */
export declare function formatAddress(address: MailAddress): string;
