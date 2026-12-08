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
