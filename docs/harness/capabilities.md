# Capability inventory

Read this when you add or change a behavior, or when you pick the next test to write.

Each row is one behavior of the server and the test that proves it. A row without a test is part of the test backlog.
Update this file in the same change that adds a behavior or a test.

States: `passing` (a test proves it), `untested` (no test yet), `manual` (checked by hand only).

## Startup and routing

| Behavior | Code | Test | State |
| --- | --- | --- | --- |
| Missing required env vars stop the boot, all listed at once | `src/lib/env.ts` `checkEnv()` | none | untested |
| `GET /api/health` answers with CORS headers | `src/index.ts` | `index.smoke.test.ts`: "health endpoint responds successfully with CORS headers" | passing |
| `GET /` advertises the auth docs and the Basic Auth state | `src/index.ts` | `index.smoke.test.ts`: "root endpoint advertises auth docs and disabled basic auth" | passing |
| `/api/docs` is mounted | `src/index.ts` | `index.smoke.test.ts`: "unified API docs endpoint is mounted" | passing |
| An unhandled route error returns 500 JSON and reports `E1001` | `src/index.ts` `app.onError` | none | untested |
| Numeric env vars fall back on invalid or out-of-range values | `src/config/app.config.ts` `parseNumber` | `app.config.test.ts`: "parseNumber" | passing |
| `RATE_LIMIT` is read as requests per unit (`100M`, `100h`); an invalid value or a leftover `RATE_LIMIT_WINDOW` / `RATE_LIMIT_MAX` stops the boot; only `"false"` turns rate limiting off | `src/config/app.config.ts` `parseRateLimit` | `app.config.test.ts`: "parseRateLimit", "rate limit settings at startup" | passing |
| CORS origins are normalized; invalid entries are dropped | `src/config/app.config.ts` `getAllowedOrigins` | none | untested |
| Cookie attributes follow `COOKIE_SAME_SITE` and `COOKIE_SECURE` | `src/auth.ts` (cookie block) | none | untested |

## Fraud screening (`hooks.before`)

| Behavior | Code | Test | State |
| --- | --- | --- | --- |
| Email check is fail-closed: non-200 blocks with `EMAIL_NOT_ALLOWED` | `src/auth.ts` | none | untested |
| Unreachable fraud API blocks with `FRAUD_CHECK_UNAVAILABLE` | `src/auth.ts` | none | untested |
| `BLOCK_PUBLIC_DOMAIN_SIGNUP` blocks free providers | `src/auth.ts` | none | untested |
| IP threat verdict blocks with `IP_NOT_ALLOWED`; other IP results allow | `src/auth.ts` | none | untested |
| Screening covers `/sign-up/email` and `/sign-in/email-otp` only | `src/auth.ts` | none | untested |

## OAuth and tokens

| Behavior | Code | Test | State |
| --- | --- | --- | --- |
| GitHub verified emails are reconciled into `user_emails` | `src/auth.ts` `hooks.after` | none | untested |
| JWT carries `isTwoFactorEnabled` and `isCredentialBased` | `src/auth.ts` `definePayload` | none | untested |
| Passkeys are named from the authenticator AAGUID | `src/auth.ts` `passkey` | none | untested |

## Email

| Behavior | Code | Test | State |
| --- | --- | --- | --- |
| Every email kind renders with its subject and branding | `src/lib/email-templates.ts` | `email-templates.test.ts`: "default email templates" | passing |
| Custom templates override per file and fall back to the defaults | `src/lib/email-templates.ts` | `email-templates.test.ts`: "custom email templates" | passing |
| Broken templates fail the boot (syntax, missing link, `{{{ }}}`, layout blocks) | `src/lib/email-templates.ts` | `email-templates.test.ts`: the "rejects ..." and "throws ..." tests | passing |
| Expiry values are numbers; templates write the units | `src/lib/email-templates.ts` | `email-templates.test.ts`: "expiresIn ..." | passing |
| `config.json` sender name and subjects merge and are validated | `src/lib/email-templates.ts` | `email-templates.test.ts`: "config.json ..." | passing |
| Change-email tokens are told apart from sign-up tokens | `src/lib/email-verification-token.ts` | `email-verification-token.test.ts` | passing |
| With email OTP on, sign-up verification sends a code instead of a link | `src/auth.ts` `sendVerificationEmail` | none | untested |
| A failed send reports a 13xx code once and does not leak the address | `src/lib/email.ts`, `src/auth.ts` | none | untested |

## Internal user API and Basic Auth

| Behavior | Code | Test | State |
| --- | --- | --- | --- |
| `/api/users/*` answers 503 when Basic Auth is not configured | `src/index.ts` | `index.smoke.test.ts`: "user API returns 503 when basic auth is not configured" | passing |
| `/api/users/*` returns 200, 404 and 500 with safe DTOs | `src/routes/users.route.ts` | none | untested |
| Right credentials pass; wrong, partial or missing ones answer 401, fast and in constant time | `src/middleware/api-key.middleware.ts` `validateBasicAuth` | `api-key.middleware.test.ts`: "validateBasicAuth" | passing |
| `API_ALLOWED_IPS` blocks other IPs (exact and CIDR) | `src/middleware/api-key.middleware.ts` | none | untested |
| Wrong logins lock an IP (IPv6 by /64) with 429 and `Retry-After`; the cooldown doubles up to 7D; a right login or 7 quiet days reset it; memory is bounded | `src/middleware/basic-auth-lockout.ts` | `basic-auth-lockout.test.ts` | passing |
| The lockout runs only without `API_ALLOWED_IPS`, answers before the credential check and logs `W1505` once per lockout | `src/middleware/api-key.middleware.ts` `validateBasicAuth` | `api-key.middleware.test.ts`: "Basic Auth lockout", "Basic Auth lockout with API_ALLOWED_IPS" | passing |
| Invalid `BASIC_AUTH_MAX_FAILURES` / `BASIC_AUTH_COOLDOWN` stop the boot | `src/config/app.config.ts` | `app.config.test.ts`: "parseMaxFailures", "Basic Auth lockout settings at startup" | passing |
| Proxy headers are trusted only from `TRUSTED_PROXIES` (IPv4 and IPv6, exact and CIDR) | `src/middleware/api-key.middleware.ts` `getClientIP` | `api-key.middleware.test.ts`: "getClientIP" | passing |
| The client IP is canonical (IPv6 compressed, IPv4-mapped as IPv4, port dropped); a header that is not an IP counts as missing | `src/middleware/api-key.middleware.ts` `normalizeIP` | `api-key.middleware.test.ts`: "getClientIP" | passing |

## Error reporting

| Behavior | Code | Test | State |
| --- | --- | --- | --- |
| Free text is scrubbed (emails, IPs, credentials, query strings) | `src/lib/scrub.ts` | `error-reporting.test.ts`: "scrub" | passing |
| Log lines start with the code and mask IDs | `src/lib/error-reporting.ts` | `error-reporting.test.ts`: "reportServerError / logServerWarning" | passing |
| Drizzle errors never show the query or its parameters | `src/lib/error-reporting.ts` | `error-reporting.test.ts`: "a Drizzle error never shows its query or parameters" | passing |
| Sentry events lose user, extra, headers, cookies and query text | `src/lib/sentry.ts` `scrubEvent` | `error-reporting.test.ts`: "scrubEvent" | passing |
| Each error code is used at exactly one call site | `src/lib/error-codes.ts` | `error-reporting.test.ts`: "every code is used at exactly one call site" | passing |

## Repo rules

| Behavior | Code | Test | State |
| --- | --- | --- | --- |
| No em dash in code, docs or config | tracked and new files | `repo-rules.test.ts`: "no em dash ..." | passing |
| Every env var read in `src/` is in `.env.sample` | `src/**/*.ts`, `.env.sample` | `repo-rules.test.ts`: "every env var ..." | passing |

## End to end

| Behavior | Code | Test | State |
| --- | --- | --- | --- |
| Sign up, verify, sign in, get a JWT, look up the user, against real Postgres | whole app | none | untested |
| `push` creates the full schema on an empty database | `docker-entrypoint.sh` | none | manual |
