# Security policy

Mimar is in alpha: every release is 0.0.x. Security reports are welcome.

## Reporting a vulnerability

Report it privately, through GitHub's private vulnerability reporting ("Report a vulnerability" on this repository's Security tab). Do not open a public issue, discussion or pull request.

Say what is affected, how to reproduce it, and the impact you expect. You get an answer within five working days. A fix is released before the details are published, and you are credited unless you ask not to be.

## Supported versions

| Versions  | Security fixes                                                                        |
| --------- | ------------------------------------------------------------------------------------- |
| 0.x (now) | The latest minor version. While Mimar is in alpha (0.0.x), that is the latest release |
| From 1.0  | The current minor version and the one before it                                       |

## What protects an application

The [security guide](https://github.com/mimarjs/docs/blob/main/security.md) lists the defaults that protect an application (escaped output, encrypted cookies, CSRF checks, body limits and route timeouts, inputs that must declare who may send them, and more) and the switch that turns each one off. It also lists the parts of the framework where a mistake would be a vulnerability, with the tests that guard each one, including the fuzz tests of the hand-written parsers.

## Releases and dependencies

- Packages are published by the release workflow in a protected environment, with npm's trusted publishing (no npm token) and a provenance statement on every package. Publishing is staged: a release can be installed only after the owner approves it on npmjs.com.
- On every pull request and on `main`, CI runs `npm audit` against the two runtime dependencies (busboy, @clack/prompts) and every optional peer, at the versions the framework allows (`node tools/audit.ts`). An advisory of moderate severity or higher fails the build.
