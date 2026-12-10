---
"mimarjs": patch
---

Password confirmation and two-factor authentication, in `mimarjs/auth`, for the starter kits' new two-factor option:

- **`confirmPassword()`** middleware asks a signed-in user for their password again before a sensitive page, sending them to the `confirmPassword` page of `auth.pages` (a new, optional page) and back, or answering 423 to a JSON client. **`auth.confirmPassword(password)`** checks it and records the time; a confirmation lasts `AUTH_PASSWORD_TIMEOUT` (3 hours, the new `auth.passwordTimeout` setting).
- **`twoFactor`**: `generateSecret()`, `url()` (the `otpauth://` setup URL), `qrCode()` (an SVG QR code, made without a dependency), `verify()` (TOTP as authenticator apps make them; each code accepted once, never an older one), `recoveryCodes()`, `redeemRecoveryCode()` (a recovery code checked in constant time, and the codes left), and `code()` for tests.

Upgrading: nothing to change. `config/auth.ts` can add `auth.passwordTimeout = env.duration('AUTH_PASSWORD_TIMEOUT', '3 hours')`, as `npx mimar config:publish auth --force` writes it.
