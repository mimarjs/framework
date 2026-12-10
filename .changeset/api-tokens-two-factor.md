---
"mimarjs": patch
---

`npx mimar install:api` asks for the second factor in applications made with the starter kits' two-factor option. When `app/models/user.ts` has `twoFactorSecret`, `twoFactorRecoveryCodes` and `twoFactorConfirmedAt`, `POST /api/tokens` answers a user who turned two-factor authentication on with a 422 on `code` until the request also carries a `code` from their authenticator app (checked with `twoFactor.verify()`) or a `recoveryCode` (used up). Wrong codes are limited to five a minute for the user, from any address. Applications without those columns get the same files as before.

Upgrading: nothing to change. The command looks at the model when it runs, so an application that adds the columns after running it keeps a handler that takes the password alone; `authentication.md` shows the check to add.
