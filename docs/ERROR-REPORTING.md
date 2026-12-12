# Server-side error reporting

Every error and warning at request time (auth hooks, email callbacks, the internal user API, Basic Auth, the database
pool) goes through one helper. It writes one safe line to the server log and, when `SENTRY_DSN` is set, sends the same
to Sentry.

## Finding where an error came from

Each report carries a fixed code. The log line starts with it, and so does the Sentry issue's title (with the
`errorCode` tag):

```text
[E1107] src/auth.ts hooks.before: fraud API unreachable or answered badly, sign-up blocked (fail-closed) | TimeoutError: The operation timed out. | email=ja***@example.com
```

Search the repo for the number (`1107`): it appears in `src/lib/error-codes.ts` with its description, and at exactly
one call site. A line starting with `W` (`[W1503]`) is a warning: a blocked sign-up, a failed Basic Auth login, a
degraded fallback. Warnings stay in the log and never go to Sentry.

Codes come in blocks of 100 per area (`error-codes.ts` lists them):

| Block | Area |
| --- | --- |
| 1000 | Core: unhandled route errors, the Postgres pool |
| 1100 | Fraud check on sign-up (`hooks.before`) |
| 1200 | GitHub email sync after OAuth (`hooks.after`) |
| 1300 | Transactional email (Resend) |
| 1400 | Internal user API (`/api/users/*`) |
| 1500 | Basic Auth and client IP |
| 1600 | Account deletion (`user.deleteUser` in `src/auth.ts`) |

## What a report contains

- The code and its description.
- What failed:
  - for a call to another service: the service (`github`, `resend`), method, path (IDs only, no query string) and
    HTTP status;
  - for a database error: the Postgres error class, its SQLSTATE and a scrubbed message;
  - for anything else: the error type, its code (`ECONNREFUSED`) and a scrubbed message. Sentry also gets the stack
    frames.
- The values the call site passes: user ID, masked email (`ja***@example.com`), masked IP (`203.0.x.x`), HTTP status,
  email type, paging values, a lockout's `cooldownSeconds` and `lockedIps`. Any other value must look like an ID or it shows as `[redacted]`.

## What it never contains

- Basic Auth credentials, session cookies, JWTs, OAuth access tokens, API keys.
- Request or response bodies, query strings, verification URLs and tokens, OTP codes.
- Full email addresses or IP addresses.
- SQL text and query parameters.

How:

- **No raw errors:** the helper never logs or sends the caught error object. A Drizzle error message holds the SQL and
  its parameters (an email address, for example); only the Postgres error that caused it is described.
- **Scrubbing:** messages pass `scrubText` (`src/lib/scrub.ts`). It removes credentials, JWTs, connection-string
  passwords, emails (also URL-encoded), IP addresses, query strings, data URIs and long opaque strings, and caps the
  message at 300 characters.
- **Parse errors:** a `SyntaxError` is reported as "malformed input", since its message quotes the input.
- **Sentry setup** (`src/lib/sentry.ts`): `dataCollection` collects no user info, cookies, headers, bodies, query
  parameters or database query data. `beforeSend` strips `user`, `extra`, request headers, cookies, body and query on
  every event, also on the ones Sentry records by itself (uncaught exceptions). Console breadcrumbs and local
  variables are off.

## Adding a report

```ts
import { reportServerError } from "./lib/error-reporting";

} catch (error) {
  reportServerError(1404, error, { userId });
  return c.json({ success: false, error: "Internal server error", message: "..." }, 500);
}
```

1. Add the next free number of the area's block to `ERROR_CODES` in `src/lib/error-codes.ts`, with
   `"<file or route> <function>: what failed"`. TypeScript rejects a code that is not registered.
2. Use each code at one call site only (a test in `src/lib/error-reporting.test.ts` checks this). Never reuse or
   renumber a code: old log lines and Sentry issues refer to it.
3. Pass only the keys `ErrorIds` allows. Pass `email` and `ip` raw: the helper masks them. Never pass names, tokens,
   URLs with tokens, or bodies, and never `console.error(error)`.
4. `logServerWarning(code, error?, ids?)` is for things that are not faults of ours. It is logged only.
5. For a failed HTTP call, throw or pass an `UpstreamHttpError` (`src/lib/errors.ts`) instead of a free-text error.

## Configuration

| Variable | Use |
| --- | --- |
| `SENTRY_DSN` | Empty: Sentry is off and errors only go to the log. |
| `SENTRY_TRACES_SAMPLE_RATE` | Optional, `0` to `1`. Empty or invalid: tracing is off. |

`SENTRY_SEND_DEFAULT_PII` is no longer read: `@sentry/bun` v11 removed the option, and personal data is never sent.
The app prints a warning at startup when it is still set to `true`.

The environment sent to Sentry is `NODE_ENV`.

### Running on Bun

At startup the SDK may print: `[Sentry] No diagnostics-channel injection detected. Channel-based integrations will
not record spans or capture errors.` This concerns the SDK's automatic tracing integrations. Every report above is
sent explicitly and works without it.
