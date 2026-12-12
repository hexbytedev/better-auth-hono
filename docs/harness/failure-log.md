# Failure log

Read this when a task failed or needed rework, and when you pick the next harness improvement.

Add one row for every agent task that failed, needed rework, or was caught by review instead of a check. Name the
layer that caused it:

- **spec**: the task description was unclear or wrong.
- **context**: the needed fact was missing, stale or hard to find.
- **environment**: a tool, permission or setup problem.
- **verification**: no check caught the mistake.
- **state**: work was lost or repeated across sessions.

The harness fix names the check, rule or doc that now prevents it.

| # | Date | Task | Outcome | Layer | Harness fix |
| --- | --- | --- | --- | --- | --- |
| 1 | 2026-11-29 | Coded Sentry error reporting | `@sentry/bun` v11 removed `sendDefaultPii`. The code still passed it, and lint, build and tests stayed green. Found by reading the types by hand. | verification | `bun run typecheck`, part of `bun run check` and CI. |
| 2 | 2026-11-29 | Coded Sentry error reporting | The agent read files in `node_modules/` to inspect Sentry types, although `AGENTS.md` forbids it. The rule existed only as prose. | environment | Deny rules in `.claude/settings.json`. |
| 3 | 2026-11-29 | Console log inventory | Line numbers in `docs/CONSOLE-LOGS.md` were off right after writing. Found by a manual re-check. | verification | Line numbers removed from the doc; calls are found by message or code. |
| 4 | 2026-11-30 | Harness audit | `CLAUDE.md` said fraud screening runs on `/sign-up/email` only; the code also screens `/sign-in/email-otp`. `AGENTS.md` named `@hono/zod-validator`, which is not a dependency. | context | Fixed in `docs/ARCHITECTURE.md` and `docs/CODE-STYLE.md`. |
| 5 | 2026-12-07 | Harness migration | `docs/CONSOLE-LOGS.md` line numbers for E1201 and W1502 to E1504 were stale after #380, and `capabilities.md` still listed the Basic Auth credential check as untested. | verification | Same as row 3; `capabilities.md` updated. |
| 6 | 2026-12-08 | Rate limit and client IP review | Found by review, not by a check: `RATE_LIMIT_WINDOW` / `RATE_LIMIT_MAX` were parsed with a bare `parseInt`, so a non-numeric value became `NaN` and no request was ever limited. `getClientIP()` passed header values that were not IPs on to Better Auth, and stripped `::ffff:` as text, which broke the hex form of IPv4-mapped IPv6. | verification | The rate limit is one validated var, `RATE_LIMIT`, that stops the boot when invalid; `getClientIP` validates with `ipaddr.js`; tests in `app.config.test.ts` and `api-key.middleware.test.ts`. |
| 7 | 2026-12-12 | Account deletion review | Found by review, not by a check: the cleanup matched an email anywhere in a verification row, so deleting `ada@example.com` also deleted the OTP of `x-ada@example.com`. The 2FA attempt counter was left behind, and `/delete-user` had only the general rate limit. No test touched a real database, so none of this could fail CI. | verification | Exact OTP identifier pattern; counter deleted with its challenge; `/delete-user` limited to 3 per 10 minutes; `account-deletion.service.db.test.ts` runs against a real Postgres when `TEST_DATABASE_URL` is set; it skips in CI (checked by putting the old pattern back: the test fails). |
| 8 | 2026-12-12 | Account deletion PR review | Found by the PR review bot after row 7's fix: the OTP type part was open-ended, so `ada@…` matched the row of `x-otp-ada@…`; searching identifiers for the user ID matched another person's address that contains it; and a `user_emails` alias that is another user's primary email took that user's OTPs with it. | verification | Types come from `OTP_TYPES`; the identifier ID check is gone; such aliases are skipped. Each case is a row in `account-deletion.service.db.test.ts`. |
