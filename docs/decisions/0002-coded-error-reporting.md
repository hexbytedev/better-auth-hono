# 0002: Coded error reporting, no personal data to Sentry

Status: Accepted (commit `cbe4db1`, 2026-11-29).

## Decision

- Every request-time error or warning goes through `reportServerError` or `logServerWarning` in
  `src/lib/error-reporting.ts`.
- Each call site has its own fixed code (`E1107`, `W1503`) from `src/lib/error-codes.ts`, in blocks of 100 per
  area. A test enforces one call site per code.
- The helper never logs the raw error. It masks emails and IPs and scrubs free text.
- Sentry turns off all data collection and strips events in `beforeSend`. Warnings go to the log only.

## Why

- A code in a log line or a Sentry issue leads to one place in the code, without a stack trace.
- `@sentry/bun` v11 collects headers, cookies and request bodies by default, and a Drizzle error message contains
  the SQL parameters. Raw reporting would send personal data and secrets to a third party.
- Before this change, one failed email produced two Sentry events (one in `email.ts`, one in the caller).

## Rejected alternatives

- Direct `console.error(error)` and `Sentry.captureException(error)` at each call site: simple, but leaks data and
  gives no stable way to find the source.
- Relying on Sentry's own data scrubbing: it runs on Sentry's side, after the data has left the server.

## Consequences

- A new report needs a new code, a row in `docs/CONSOLE-LOGS.md`, and the rules in `docs/ERROR-REPORTING.md`.
- Sentry events carry less context. The `ids` context holds only masked or ID-like values.
