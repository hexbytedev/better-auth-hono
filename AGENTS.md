# AGENTS.md

Audience: anyone, human or agent, who changes this repository. Operators who deploy the Docker image read
`README.md`. Email designers read `templates/email/README.md`.

This file is the single entry point. It holds the hard constraints, the commands, the definition of done and links
to topic docs. Everything else lives in the linked docs.

## Hard constraints

1. Use Bun for everything (install, run, test). Do not use Node, npm, yarn or pnpm.
2. Do not read, list, search or modify any path that `.gitignore` matches. The only exceptions are `.env.sample`
   and `.env.example`. The full rules are in "Access rules" at the end of this file.
3. Do not write to `dist/`. `bun run build` writes there, so run it only with the user's permission.
4. Do not change Better Auth itself. Put all customization in `src/auth.ts` and the code around it.
5. Read env vars at module scope only, through the helpers in `src/lib/env.ts`, so that `checkEnv()` sees them at
   startup. Never read them inside a request handler.
6. Report request-time errors with `reportServerError(code, error, ids)` and warnings with
   `logServerWarning(code, error?, ids?)`. Never call `console.error(error)` or `Sentry.captureException` directly:
   a raw error can carry SQL parameters, headers or tokens.
7. Give each new report call its own new code in `src/lib/error-codes.ts`. Never reuse or renumber a code.
8. Use `console.log` and `console.warn` only for startup info and config warnings.
9. Never return raw database rows from a route. Shape the response through the service DTOs
   (`UserResponseSchema`).
10. Never log secrets, full credentials, full email addresses or full IP addresses.
11. Never use `any`. Use `unknown` only for values that are truly untyped (caught errors,
    `Record<string, unknown>`), and narrow it with a type guard before use.
12. Never use the em dash character (U+2014) in code comments, docs, Markdown, `.env.sample`, shell comments or
    OpenAPI description strings. Use a comma, colon, semicolon, parentheses or a separate sentence instead. Do not
    replace it with `-` or `--`. `src/repo-rules.test.ts` checks this.
13. Update the docs in the same change as the code. A change to a `console.*` call or a report call updates
    `docs/CONSOLE-LOGS.md`. A new env var updates `.env.sample` (`src/repo-rules.test.ts` checks this).
14. Tests that import `src/index.ts` or `src/auth.ts` must set the full fake env first, as
    `src/index.smoke.test.ts` does. Otherwise `checkEnv()` fails.
15. Make the smallest change that completes the task fully. When you add, change or remove a feature, update or
    delete everything it touches (code, tests, env vars, docs) in the same change. No half-done work and no
    unrelated refactoring.
16. Write a comment only where the code does not explain itself: short, plain words that say why. Do not restate
    the code, and do not leave comments about the change itself ("moved", "new", "fixed").

## Project overview

A deployable Better Auth server wrapped in Hono, running on Bun, with Drizzle ORM over PostgreSQL and Resend for
email. It ships as one Docker image. The design rule: keep Better Auth unmodified and customize around it.

- Entry: `src/index.ts` (env, Sentry init, routing, CORS).
- Auth config: `src/auth.ts`.
- Database: `src/db/`.
- Internal user API: `src/routes/users.route.ts` and `src/services/user.service.ts`.

## Commands

Install and run:

- `bun install`
- `bun run dev`: start with hot reload.
- `bun run build`: bundle into `dist/` (see constraint 3). `bun run start` runs the bundle.

Check:

- `bun run lint`: Biome check with fixes. `bun run lint:check`: check only.
- `bun run format`: Biome format with fixes.
- `bun run typecheck`: `tsc` without output.
- `bun run test`: all tests. One file: `bun test src/index.smoke.test.ts`. One test: `bun test -t "<name>"`.
- `bun run check`: `lint:check`, `typecheck` and `test`, stopping at the first failure.

Database (each reads `DATABASE_URL` from `.env.local`, so ask the user before running one):

- `bun run push`: sync `src/db/schema.ts` to the database. It prompts before risky changes, so it needs a TTY.
- `bun run generate`: optional; record the change as versioned SQL in `drizzle/`.
- `bun run studio`: open Drizzle Studio.

CI (`.github/workflows/ci.yml`) runs `bun run check`, `bun run build` and `bun audit --audit-level=high` on every
push and pull request. CI has no database, so the `*.db.test.ts` tests skip there; run them locally before you
change the code they cover (see `docs/CODE-STYLE.md`). There is no pre-commit hook: run `bun run lint` before you commit, or CI fails.

## Definition of done

A change is done when:

1. `bun run check` passes.
2. `git status` shows only the files the task meant to change.
3. Docs affected by the change are updated (constraint 13).

## Session routine

Start of a session:

1. For a task that touches several files, fill in the task contract (`docs/harness/task-contract.md`).
2. Read the decisions in `docs/decisions/` that touch the task.
3. Run `bun run check`, so you know the state before you change anything.

End of a session:

1. Run the definition of done.
2. Remove debug output and scratch files.
3. If a check or a review caught a mistake, add a row to `docs/harness/failure-log.md`.
4. Commit only when the user asks.

## Topic docs

Read a doc only when its condition applies:

| Read this | When |
| --- | --- |
| `docs/ARCHITECTURE.md` | You need the boot order, the auth hooks, the database layer or the deployment model. |
| `docs/CODE-STYLE.md` | You write code, tests or Markdown. |
| `docs/ERROR-REPORTING.md` | You add, move or remove an error or warning report. |
| `docs/CONSOLE-LOGS.md` | You add, move or remove a `console.*` call. |
| `.claude/skills/add-env-var/SKILL.md` | You add an env var. |
| `.claude/skills/db-migration/SKILL.md` | You change the database schema. |
| `.claude/skills/add-auth-provider/SKILL.md` | You add a social provider, a plugin or an auth email. |
| `templates/email/README.md` | You change an email template. |
| `docs/decisions/` | You are about to change a design decision. |
| `docs/releases/` | You prepare a release or change something operators must act on. |
| `docs/harness/` | You plan a task, log a failure, or work on the harness itself. |

## Access rules

These rules protect secrets and keep agents out of large generated directories. `.claude/settings.json` enforces
part of them for Claude Code; the rest relies on these rules.

- Treat every `.gitignore` pattern as a denylist (for example `node_modules/`, `dist/`, `.env`, `.env.local`,
  `coverage/`, `*.log`).
- Allowlist: `.env.sample` and `.env.example` may be read. Any other ignored path needs the user's explicit
  permission for that exact path.
- Negated `.gitignore` entries (lines starting with `!`) are not allowed automatically.
- Refuse a glob or recursive search that can match a denied path. Ask for a narrower pattern instead.
- Refuse a shell command that reads or writes a denied path (for example `cat .env`, `rm -rf node_modules`, or a
  command that writes `dist/`), unless the user permits that exact command and path.
- When you refuse, name the `.gitignore` pattern that blocks the request and say how to grant access: an explicit
  `allow: <path>` from the user, or a change to `.gitignore`.
