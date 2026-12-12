# Console log inventory

Every `console.*` call in `src/` (test files excluded; they only spy on `console`). Find a call by its message
or its code; line numbers are not listed because they change with every edit. This project has no client-side
code: everything runs on the server (Bun), so every line below goes to the server log (`docker logs`), never to a
browser. The API docs page at `/api/docs` is rendered by Scalar's own script, which this project does not log from.

Purpose:

- **Startup info**: printed once at boot to show the active configuration.
- **Config warning**: printed once at boot when a setting is invalid and a fallback is used.
- **Debug**: traces a normal request flow; not an error.
- **Error catching**: reports a failure (or a notable event) at request time, with an error code.

## Current console calls

| # | File | Location | Side | Level | Prints | Reason | Purpose |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | `src/index.ts` | module scope, after `checkEnv()` | Server | `log` | `Allowed Origins: [...]` | Shows the CORS / trusted origins in effect | Startup info |
| 2 | `src/index.ts` | module scope | Server | `log` | `App Port: 8558` | Shows the listening port | Startup info |
| 3 | `src/index.ts` | module scope | Server | `log` | `App Host: ...` | Shows the bind address | Startup info |
| 4 | `src/index.ts` | module scope, `isBasicAuthEnabled` | Server | `log` | `Basic Authentication: ENABLED` | Shows that `/api/users/*` is mounted | Startup info |
| 5 | `src/index.ts` | module scope, `isBasicAuthEnabled` | Server | `log` | `Protected routes: ... accessible with credentials` | Continuation of row 4 | Startup info |
| 5a | `src/index.ts` | module scope, `isLockoutEnabled` | Server | `log` | `Lockout: 3 wrong logins lock an IP for 900s, doubling on each repeat up to 7 days` | Shows the Basic Auth lockout settings | Startup info |
| 5b | `src/index.ts` | module scope, `isBasicAuthEnabled`, lockout off | Server | `log` | `Lockout: off, API_ALLOWED_IPS admits only the listed IPs` | Says why there is no lockout | Startup info |
| 6 | `src/index.ts` | module scope, else branch | Server | `log` | `Basic Authentication: DISABLED` | Shows that `/api/users/*` answers 503 | Startup info |
| 7 | `src/index.ts` | module scope, else branch | Server | `log` | `API_AUTH_USER or API_AUTH_PASSWORD not configured` | Says why it is disabled | Startup info |
| 8 | `src/index.ts` | module scope, else branch | Server | `log` | `Protected routes: /api/users/* are NOT mounted` | Continuation of row 6 | Startup info |
| 9 | `src/auth.ts` | module scope, cookie settings | Server | `warn` | `COOKIE_SAME_SITE=none requires COOKIE_SECURE=true` | Browsers reject SameSite=None cookies without Secure | Config warning |
| 10 | `src/auth.ts` | `hooks.before`, fraud check on sign-up | Server | `log` | `Checking IP: 203.0.x.x for email: ja***@example.com` | Traces the IP step of the fraud check (masked values) on every screened sign-up | Debug |
| 11 | `src/config/app.config.ts` | `parseNumber()` | Server | `warn` | `Invalid <NAME>: "<value>". Using default: <n>` | A numeric env var is not a number | Config warning |
| 12 | `src/config/app.config.ts` | `parseNumber()` | Server | `warn` | `<NAME> <n> is outside [min, max]. Using default: <n>` | A numeric env var is out of range | Config warning |
| 13 | `src/config/app.config.ts` | `normalizeOrigin()` | Server | `warn` | `[CORS] Ignoring origin with no usable value` | An `ALLOWED_ORIGINS` / `CLIENT_URL` entry has an opaque origin | Config warning |
| 14 | `src/config/app.config.ts` | `normalizeOrigin()` | Server | `warn` | `[CORS] Ignoring invalid origin entry` | An origin entry is not a valid URL | Config warning |
| 15 | `src/lib/sentry.ts` | `tracesSampleRateOf()` | Server | `warn` | `[Sentry] Invalid SENTRY_TRACES_SAMPLE_RATE ... Tracing is off.` | The sample rate is not a number in [0, 1] | Config warning |
| 16 | `src/lib/sentry.ts` | `initSentry()` | Server | `log` | `[Sentry] Off (SENTRY_DSN not set)` | Shows that errors only go to the log | Startup info |
| 17 | `src/lib/sentry.ts` | `initSentry()` | Server | `warn` | `[Sentry] SENTRY_SEND_DEFAULT_PII is no longer supported and is ignored` | The option was removed in `@sentry/bun` v11 | Config warning |
| 18 | `src/lib/sentry.ts` | `initSentry()` | Server | `log` | `[Sentry] On (<dsn host>), traces sample rate ...` | Shows that Sentry is active (host only, no key) | Startup info |
| 19 | `src/lib/env.ts` | `envWithDefault()` | Server | `log` | `[ENV] <NAME> not set, using default: "<value>"` | An optional env var falls back to its default | Startup info |
| 20 | `src/lib/env.ts` | `checkEnv()` | Server | `error` | `N required environment variables are missing: ...` | Fail-fast gate; the process exits right after | Error catching (startup) |
| 21 | `src/lib/error-reporting.ts` | `reportServerError()` | Server | `error` | `[E<code>] <description> \| <what failed> \| <ids>` | The single sink for every request-time error (see the table below); also sent to Sentry | Error catching |
| 22 | `src/lib/error-reporting.ts` | `logServerWarning()` | Server | `warn` | `[W<code>] <description> \| <ids>` | The single sink for every request-time warning; log only | Error catching (warning) |
| 23 | `src/lib/email-templates.ts` | `resolveTemplatesDir()` | Server | `log` | `[EMAIL] Using the built-in email templates` | `EMAIL_TEMPLATES_DIR` is not set | Startup info |
| 24 | `src/lib/email-templates.ts` | `resolveTemplatesDir()` | Server | `warn` | `[EMAIL] EMAIL_TEMPLATES_DIR (...) is not a directory` | Wrong mount path; falls back to the built-in templates | Config warning |
| 25 | `src/lib/email-templates.ts` | `resolveTemplatesDir()` | Server | `warn` | `[EMAIL] EMAIL_TEMPLATES_DIR (...) is not readable` | Permissions; falls back to the built-in templates | Config warning |
| 26 | `src/lib/email-templates.ts` | `resolveTemplatesDir()` | Server | `warn` | `[EMAIL] EMAIL_TEMPLATES_DIR (...) contains no template files` | Empty mount; falls back to the built-in templates | Config warning |
| 27 | `src/lib/email-templates.ts` | `resolveTemplatesDir()` | Server | `log` | `[EMAIL] Using templates from <dir>, overriding: ...` | Shows which template files are overridden | Startup info |

Not counted: `docker-entrypoint.sh` prints with `echo` (container start-up messages), and Better Auth's internal
logger writes its own lines (for example "Failed to send the sign-up verification email").

## Request-time logs routed through error codes

These were direct `console.*` and/or `Sentry.captureException` calls before. They now go through
`reportServerError` (`E`, log and Sentry) or `logServerWarning` (`W`, log only), so each line starts with a code that
appears at exactly one place in the code. See [ERROR-REPORTING.md](ERROR-REPORTING.md).

| Code | File | Location | Side | Level | Reason | Purpose | Before |
| --- | --- | --- | --- | --- | --- | --- | --- |
| E1001 | `src/index.ts` | `app.onError()` | Server | `error` + Sentry | A route handler threw and did not handle it | Error catching | New (Hono printed the raw error) |
| E1002 | `src/db/index.ts` | `pool.on("error")` | Server | `error` + Sentry | An idle Postgres client lost its connection | Error catching | `console.error` + Sentry |
| W1101 | `src/auth.ts` | `hooks.before`, email check | Server | `warn` | Fraud API did not allow the email (non-200), sign-up blocked | Error catching (warning) | `console.log` |
| W1102 | `src/auth.ts` | `hooks.before`, public domain | Server | `warn` | Public email domain blocked (`BLOCK_PUBLIC_DOMAIN_SIGNUP`) | Error catching (warning) | `console.log` |
| W1103 | `src/auth.ts` | `hooks.before`, IP check | Server | `warn` | IP flagged as a threat, sign-up blocked | Error catching (warning) | `console.log` |
| W1104 | `src/auth.ts` | `hooks.before`, IP check | Server | `warn` | IP check answered non-200, sign-up allowed | Error catching (warning) | `console.log` |
| E1105 | `src/auth.ts` | `hooks.before`, IP check | Server | `error` + Sentry | IP check request failed, sign-up allowed (fail-open) | Error catching | `console.error` + Sentry |
| W1106 | `src/auth.ts` | `hooks.before`, IP check | Server | `warn` | Client IP unknown, IP check skipped | Error catching (warning) | `console.log` |
| E1107 | `src/auth.ts` | `hooks.before`, fraud check | Server | `error` + Sentry | Fraud API unreachable or answered badly, sign-up blocked (fail-closed) | Error catching | `console.error` + Sentry |
| E1201 | `src/auth.ts` | `hooks.after`, GitHub emails | Server | `error` + Sentry | GitHub `GET /user/emails` answered an error status | Error catching | `console.error` + Sentry |
| E1202 | `src/auth.ts` | `hooks.after`, GitHub emails | Server | `error` + Sentry | Storing the GitHub emails in `user_emails` failed | Error catching | `console.error` + Sentry |
| E1203 | `src/auth.ts` | `hooks.after`, GitHub emails | Server | `error` + Sentry | Fetching or reading the GitHub emails failed | Error catching | `console.error` + Sentry |
| E1301 | `src/auth.ts` | `sendResetPassword` | Server | `error` + Sentry | Password reset email failed | Error catching | `console.error` + Sentry |
| E1302 | `src/auth.ts` | `sendVerificationEmail` (change email) | Server | `error` + Sentry | Change-email verification link failed | Error catching | Sentry only |
| E1303 | `src/auth.ts` | `sendVerificationEmail` (OTP on) | Server | `error` + Sentry | Sign-up verification code failed | Error catching | Sentry only |
| E1304 | `src/auth.ts` | `sendVerificationEmail` (link) | Server | `error` + Sentry | Sign-up verification link failed | Error catching | Sentry only |
| E1305 | `src/auth.ts` | `emailOTP.sendVerificationOTP` | Server | `error` + Sentry | OTP email failed | Error catching | Sentry only |
| E1306 | `src/auth.ts` | `sendChangeEmailConfirmation` | Server | `error` + Sentry | Change-email confirmation failed | Error catching | `console.error` + Sentry |
| E1307 | `src/auth.ts` | `sendDeleteAccountVerification` | Server | `error` + Sentry | Account deletion email failed | Error catching | `console.error` + Sentry |
| E1601 | `src/auth.ts` | `deleteUser.beforeDelete` | Server | `error` + Sentry | Removing the user's verification rows failed, deletion aborted | Error catching | `console.error` + Sentry |
| E1602 | `src/auth.ts` | `deleteUser.afterDelete` | Server | `error` + Sentry | Removing verification rows failed after the account was deleted | Error catching | `console.error` + Sentry |
| E1401 | `src/routes/users.route.ts` | `POST /api/users/email` | Server | `error` + Sentry | Lookup by email failed | Error catching | `console.error` + Sentry, twice (route and service) |
| E1402 | `src/routes/users.route.ts` | `GET /api/users/id/:id` | Server | `error` + Sentry | Lookup by ID failed | Error catching | `console.error` + Sentry, twice (route and service) |
| E1403 | `src/routes/users.route.ts` | `GET /api/users` | Server | `error` + Sentry | Listing users failed | Error catching | `console.error` + Sentry, twice (route and service) |
| W1501 | `src/middleware/api-key.middleware.ts` | `getClientIP()` | Server | `warn` | No TCP source; fell back to `X-Real-IP` without proxy validation | Error catching (warning) | `console.warn` |
| W1502 | `src/middleware/api-key.middleware.ts` | `validateBasicAuth` | Server | `warn` | Client IP not in `API_ALLOWED_IPS` | Error catching (warning) | `console.warn` |
| W1503 | `src/middleware/api-key.middleware.ts` | `validateBasicAuth` | Server | `warn` | Wrong Basic Auth credentials | Error catching (warning) | `console.warn` |
| E1504 | `src/middleware/api-key.middleware.ts` | `validateBasicAuth` | Server | `error` + Sentry | Processing the Basic Auth header failed | Error catching | `console.error` only |
| W1505 | `src/middleware/api-key.middleware.ts` | `validateBasicAuth` | Server | `warn` | An IP was locked out after too many wrong logins; once per lockout, with the masked IP, `cooldownSeconds` and `lockedIps` (IPs locked right now). Requests during the lockout log nothing | Error catching (warning) | New |

`src/lib/email.ts` no longer reports a Resend failure itself: it throws an `EmailSendError`, and the 13xx caller
reports it once. Before, one failed email produced two Sentry events (one from `email.ts`, one from the caller).
