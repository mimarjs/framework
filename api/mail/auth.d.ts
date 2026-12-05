import type { ResetPasswordMailData, VerifyEmailMailData } from '../auth/index.ts';
/** The password reset link, sent by `passwords.sendResetLink()`. */
export declare const ResetPasswordMail: import("./mail.ts").Mail<ResetPasswordMailData>;
/** The email verification link, sent by `verification.send()`. */
export declare const VerifyEmailMail: import("./mail.ts").Mail<VerifyEmailMailData>;
