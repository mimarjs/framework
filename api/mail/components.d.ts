import { type Html } from '../view/index.ts';
declare const buttonColors: Readonly<{
    primary: "#2d3748";
    success: "#38a169";
    error: "#e53e3e";
}>;
/** A cell's content: text (escaped), a number, or markup. */
export type MailContent = string | number | Html | null | undefined | false;
/**
 * The page around a message: the application's name, the body in a white card, a copyright line. `preheader` is the
 * line inboxes show next to the subject; it is hidden in the message and left out of the plain-text part.
 */
export declare function mailLayout(body: Html, options?: {
    preheader?: string;
}): Html;
/** A call-to-action button: `button(url, 'Reset password')`. In the plain-text part: `Reset password (url)`. */
export declare function button(url: string, text: string, options?: {
    color?: keyof typeof buttonColors;
}): Html;
/** A highlighted block, for something the reader should not miss. */
export declare function panel(body: MailContent): Html;
/** A data table. The first row is the header. In the plain-text part each row is a line, its cells joined by " | ". */
export declare function table(rows: readonly (readonly MailContent[])[]): Html;
/** Small print under a rule: "If the button does not work, copy this link: …". */
export declare function subcopy(body: MailContent): Html;
/** A horizontal rule. */
export declare function divider(): Html;
export {};
