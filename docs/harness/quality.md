# Quality notes

Read this when you start work in an area you do not know, and during the monthly cleanup.

## Weak areas

- **`src/auth.ts`** is the largest module and has no direct tests. Fraud screening, the GitHub email sync, the
  JWT claims and the email callbacks are proven only by manual testing. See `capabilities.md`.
- **Client IP and `API_ALLOWED_IPS`** in `src/middleware/api-key.middleware.ts` have no tests. The credential check
  does.
- **No end-to-end test.** No test runs the app against a real database, so schema and adapter mismatches show up
  only after deployment.
- **Better Auth's own logger** prints its errors directly, without an error code (`docs/CONSOLE-LOGS.md`).

## Rules with an expiry

Rules that came from one incident. Remove each when its condition is met.

| Rule | Where | Source | Remove when |
| --- | --- | --- | --- |
| `SENTRY_SEND_DEFAULT_PII` is ignored, with a startup warning | `src/lib/sentry.ts`, `.env.sample`, `src/repo-rules.test.ts` | `@sentry/bun` v11 removed the option (2026-11-29) | No deployment sets the variable any more. |

## Monthly cleanup

Run this as its own task, separate from feature work:

1. Run `bun run check`.
2. Check each `console.*` call against `docs/CONSOLE-LOGS.md`:
   `git grep -n -e "console\." -e "\.only(" -e "TODO" -- src`.
3. Walk `capabilities.md` and add tests for the most important `untested` rows.
4. Walk the table above and the hard constraints in `AGENTS.md`. Delete any rule that no longer changes agent
   behavior.
5. Update this file.
