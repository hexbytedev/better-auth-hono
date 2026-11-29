# AGENTS.md

## Guidance for agentic coding in this repo

## Project Overview

- Runtime: Bun (server) with Hono, Better-Auth, Drizzle ORM, PostgreSQL.
- Entry: `src/index.ts` (env load, Sentry init via `src/instrument.ts`, routing, CORS).
- Error reporting: `src/lib/error-reporting.ts` + `src/lib/error-codes.ts` (coded log lines and Sentry events).
- Auth: `src/auth.ts` (Better-Auth config, hooks, plugins).
- DB: `src/db/*` (Drizzle schema and db setup).
- Internal API: `src/routes/users.route.ts` + `src/services/user.service.ts`.
- Email integration: `src/lib/email.ts` (sending) and `src/lib/email-templates.ts` (Handlebars loader; default templates in `templates/email/`).

## Agent Rules & Guidance

- Claude Code guidance is in `CLAUDE.md` (commands + architecture); reusable workflow skills live in `.claude/skills/` (`add-env-var`, `db-migration`, `add-auth-provider`).
- No Cursor rules found in `.cursor/rules/` or `.cursorrules`.
- No Copilot instructions found in `.github/copilot-instructions.md`.

## Required Environment

- Many env vars are required at module import (app fails fast).
- Use `.env.sample` as the authoritative env template; use `README.md` for deployment and workflow notes.
- `drizzle.config.ts` explicitly loads `.env.local`, so Drizzle commands require explicit permission before reading that ignored file.

### Adding a New Environment Variable

When adding a new env var, make changes in three places:

1. **`src/lib/env.ts`**: Use one of three helpers:
   - `requireEnv("NAME")`: app won't start without it (security-critical, DB credentials, API keys). Multiple missing vars are collected and reported together.
   - `envWithDefault("NAME", "default")`: has a safe fallback for local dev (e.g. `JWT_EXPIRATION_TIME`, `TOTP_ISSUER_NAME`). Logs a notice when default is used.
   - Numeric vars instead use `parseNumber` in `src/config/app.config.ts` (e.g. `TOKEN_EXPIRATION_SECONDS`, `APP_PORT`). It falls back to the default silently when unset, and warns on an invalid or out-of-range value.
   - `optionalEnv("NAME")`: truly optional, returns `undefined` if not set (e.g. feature flags, optional API URLs).

2. **`.env.sample`**: Add the variable with a comment block explaining its purpose, format, and default value. Use the same section header style as existing entries.

3. **Usage site**: Read it at module scope in the file that needs it (e.g. `src/auth.ts`, `src/lib/email.ts`, `src/db/index.ts`).

**How to judge required vs optional:**

- `requireEnv` if the app cannot function without it (auth secrets, database URL, email credentials).
- `envWithDefault` if local dev can work with a reasonable fallback but production should set it explicitly (token expiry, dev-only URLs).
- `optionalEnv` if it genuinely enables/disables a non-critical feature (fraud check URL, Sentry DSN).

**Important:** Keep all `requireEnv` / `envWithDefault` / `optionalEnv` calls at module scope, not inside request handlers. This ensures `checkEnv()` in `src/index.ts` catches missing vars before the server starts.

## Commands (Bun)

Install

- `bun install`

Run (dev)

- `bun run dev` (hot reload)

Build

- `bun run build` (Bun build into `dist/`)
- `bun run start` (runs `dist/index.js`)

Lint/Format

- `bun run lint` (Biome check + write fixes)
- `bun run lint:check` (Biome check only)
- `bun run format` (Biome format + write)

DB (Drizzle)

- `bun run push` (wrapper for `bunx drizzle-kit push` that syncs the schema to the DB; interactive, so it prompts on changes it can't apply automatically)
- `bun run generate` (wrapper for `bunx drizzle-kit generate`, optionally emits versioned SQL into `drizzle/`)
- `bun run studio` (wrapper for `bunx drizzle-kit studio`, opens Drizzle Studio)

Tests

- `bun run test`
- Single file: `bun test src/index.smoke.test.ts`
- Single test name: `bun test -t "application smoke tests"`

CI

- GitHub Actions runs CI (on push and pull requests) with `bun run lint:check`, `bun run build`, `bun run test`, and `bun audit --audit-level=high`.
- A separate workflow builds and pushes the single Docker image (serves the app; sets up the DB schema via the `push` command) on tag pushes or manual `workflow_dispatch`.

## Code Style Guidelines

### Formatting (Biome)

- Indentation: tabs.
- Line width: 100.
- Quotes: double.
- Semicolons: always.
- Run `bun run lint` before commits.

### TypeScript

- `tsconfig.json` has `strict: true`.
- Keep types explicit where inference is unclear.
- Never use `any` or `unknown`. Always provide explicit types for runtime values from external sources (e.g. `res.json()`, `fetch()` responses). Use type assertions (`as Type`) or typed wrappers instead.
- Prefer `Record<string, unknown>` over `{}` and use proper type guards when dealing with dynamic data.

### Imports

- Use ESM imports.
- Order: external packages first, then internal `./`/`../` imports.
- Avoid circular dependencies.

### Naming Conventions

- Files: kebab or dot-separated (`users.route.ts`, `app.config.ts`).
- Functions/vars: `camelCase`.
- Types/interfaces: `PascalCase`.
- Constants: `UPPER_SNAKE_CASE` for config/env values.
- Routes: keep route instances named with `*Route` suffix.

### Error Handling & Observability

- Fail fast for missing required env vars (throw early at module scope).
- Report request-time errors with `reportServerError(code, error, ids)` and warnings with
  `logServerWarning(code, error?, ids?)` from `src/lib/error-reporting.ts`. Never call `console.error(error)` or
  `Sentry.captureException` directly: the raw error can carry SQL parameters, headers or tokens.
- Each call site gets its own code in `src/lib/error-codes.ts` (blocks of 100 per area). Never reuse or renumber a
  code. Pass only `ErrorIds` keys; `email` and `ip` are masked by the helper. See `docs/ERROR-REPORTING.md`.
- Plain `console.log` / `console.warn` is only for startup info and config warnings (see `docs/CONSOLE-LOGS.md`).
- For user-facing API errors, return structured JSON with `success: false`.

### API Patterns

- Use Zod for request validation (`@hono/zod-validator`).
- Services should shape safe responses (see `UserResponseSchema`).
- Avoid exposing sensitive fields (passwords, secrets, tokens).

### Security

- Internal APIs are protected with Basic Auth middleware.
- Use `timingSafeEqual` in auth middleware (see existing pattern).
- Do not log secrets or full credentials.

### DB/Drizzle

- Schema lives in `src/db/schema.ts`.
- Prefer typed `select` projections and return safe DTOs.
- For schema changes, edit `src/db/schema.ts` then run `bun run push` to sync it to the DB (`bun run generate` optionally records
  versioned SQL in `drizzle/`).

### Better-Auth

- Keep Better-Auth config centralized in `src/auth.ts`.
- Hooks should be defensive: wrap external API calls with try/catch.
- Use `APIError` for validation/fraud-blocking flows.

### Hono Routing

- Use `Hono` routers per feature and mount in `src/index.ts`.
- Use `app.route("/path", router)`.
- Keep CORS configuration centralized (`src/config/app.config.ts`).

### Comments

- Comments are used to explain non-obvious behavior or flows.
- Prefer self-describing code; only add comments when clarity needs it.
- Never use the em dash character (U+2014) in comments or inline comments; use proper punctuation (see Markdown Formatting below).

## Markdown Formatting (for README and docs)

- Use ATX headers only (`#`, `##`, `###`). Do not use setext-style underlined headers.
- Insert an extra blank line between a header and the first following paragraph or list.
- Use `-` (dash) for list bullets. Do not use double em-dash characters in place of bullets.
- Never use the em dash character (U+2014) in docs or Markdown files. Use proper punctuation instead: a comma, colon, semicolon, parentheses, or a separate sentence, whichever fits the meaning. Do not substitute a hyphen or double hyphen (`-`, `--`) for it.
- Keep phrasing concise and avoid repeating the same claim multiple times in the same document.

## When Adding Tests (Recommended Pattern)

- Use file naming like `*.test.ts` in `src/` or `tests/`.
- If using Bun test:
  - All tests: `bun test`
  - Single file: `bun test path/to/file.test.ts`
  - Single test name: `bun test -t "name"`
- Update `package.json` with a `test` script if added.

## Common Files to Check

- `package.json` for scripts and dependencies.
- `biome.json` for lint/format rules.
- `.env.sample` for required environment variables and defaults.
- `drizzle.config.ts` for Drizzle env-loading behavior.
- `README.md` for deployment and workflow details.

## Working Agreements for Agents

- Do not modify `dist/` manually (generated output).
- Avoid editing `.env*` files unless explicitly requested.
- Keep changes focused; follow existing patterns in the file you edit.
- If unsure about behavior, read the relevant source files first.

## Access Controls - Denylist & Allowlist

- Treat the repository `.gitignore` patterns as a strict denylist for agent file access unless a specific file is explicitly allowed.
- By default the agent MUST NOT read, search, list, or modify any path that matches `.gitignore` patterns (examples: `node_modules/`, `dist/`, `.env`, `.env.local`, `.env.zyntime`, `coverage/`, `*.log`).
- Explicit allowlist: the only ignored files currently permitted for read access are `.env.sample` and `.env.example` (these were allowed by the repository owner). Any other ignored file requires explicit per-path permission.
- For glob or recursive operations (e.g., `**/*`, `src/**`): if a glob can match any denylisted path the agent must refuse and request a narrower include pattern or explicit allow for the relevant paths.
- For Bash commands: the agent will refuse to run commands that would read or write denylisted paths (for example `cat .env`, `rm -rf node_modules`, or commands that produce output in `dist/`) unless the user explicitly permits the specific command and the exact paths it will touch.
- Negated `.gitignore` entries (lines starting with `!`) are NOT automatically allowed. Treat them as denied unless the exact file path is added to the allowlist by the user.
- How to request access: provide an explicit, single-path allow request (for example: `allow: path/to/file`) or add the path to the repo owner provided allowlist; the agent will then permit reads on that path only.
- When refusing access, the agent must explain which `.gitignore` pattern blocked the request and how to grant permission safely (exact path or change to `.gitignore`).

These rules are enforced to protect secrets and reduce accidental operations against large or generated directories. Follow them strictly when writing or running automation hooks.
