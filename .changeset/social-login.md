---
"mimarjs": patch
---

Social login, in `mimarjs/socialite`:

- **Signing in.** `socialite.driver('github').redirect()` sends the user to the provider, and `await socialite.driver('github').user()` on the callback returns a `SocialUser` with `id`, `nickname`, `name`, `email`, `avatar`, `token`, `refreshToken`, `expiresIn`, `approvedScopes` and `raw`. `verifiedEmail()` is the address only when the provider verified it. The user is frozen, and its JSON leaves out the tokens. `scopes()`, `setScopes()`, `with()`, `redirectUrl()` and `stateless()` change one sign-in and return a new driver.
- **Providers.** GitHub, Google and Microsoft are built in, set up from `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `GITHUB_REDIRECT_URI` and the same for `GOOGLE_` and `MICROSOFT_` (with `MICROSOFT_TENANT`, default `common`), in a new `services` configuration section. A provider without a client ID answers 404 and logs what to set. `app.socialite().extend(name, factory)` adds a provider made with `socialite.oidc({ issuer })`, from its discovery document, or `socialite.oauth2({ authorizeUrl, tokenUrl, user })`.
- **Checks.** The callback must bring back the state the browser's session holds, used once (`InvalidStateError`, 403). The token exchange sends PKCE's verifier (S256) and the callback URL the sign-in started with. An OpenID Connect ID token must name the issuer, the client and the sign-in's nonce, and must not have expired. The callback URL must be on the request's site or on `APP_URL`'s. Each provider answer is at most 1 MB and each request at most 15 seconds. A declined sign-in is `AccessDeniedError`, 403, and any other provider failure is `ProviderError`, 502.
- **Testing.** `socialite.fake(name, user)` skips the provider: `redirect()` goes to `https://socialite.fake/<name>/authorize`, and `user()` returns the user, or throws the error given instead.
- **Users without a password.** `Authenticatable.password` may be `null`, so a user model's `column.password().nullable()` works with `auth.session()`. `auth.attempt()` and `auth.validate()` fail for such a user as for a wrong password, without reporting it, and `auth.updatePassword()` gives them one. `hash.check(password, null)` is false, after the same work as a check.

Upgrading: nothing to change. An application whose own `config/services.ts` section is read with `config(services)` keeps it; the framework's section is read with `config().services`.
