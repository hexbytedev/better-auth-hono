# Code style

Read this when you write code, tests or Markdown. The hard constraints in `AGENTS.md` take priority over this file.

## Formatting

Biome (`biome.json`) enforces formatting: tabs, line width 100, double quotes, semicolons always. Run `bun run lint`
before a commit. No pre-commit hook runs it for you, and CI fails on anything it would have fixed.

## TypeScript

- `tsconfig.json` has `strict: true`.
- Write explicit types where inference is unclear.
- Type every value from an external source (`res.json()`, `fetch()` responses) with a type assertion or a typed
  wrapper.
- Prefer `Record<string, unknown>` over `{}`, and narrow dynamic data with type guards.

## Imports

- ESM imports only.
- External packages first, then internal `./` and `../` imports.
- No circular dependencies.

## Naming

- Files: kebab case or dot-separated (`users.route.ts`, `app.config.ts`).
- Functions and variables: `camelCase`.
- Types and interfaces: `PascalCase`.
- Config and env constants: `UPPER_SNAKE_CASE`.
- Route instances end in `Route`.

## API patterns

- Validate requests with Zod schemas through `@hono/zod-openapi` (`createRoute`, `OpenAPIHono`), as in
  `users.route.ts`. The same schemas generate the `/api/docs` entries.
- User-facing API errors return structured JSON with `success: false`.
- Create one Hono router per feature and mount it in `src/index.ts` with `app.route("/path", router)`.
- Keep CORS configuration in `src/config/app.config.ts`.

## Better Auth

- Keep the Better Auth config in `src/auth.ts`.
- Wrap external API calls in hooks with `try/catch`.
- Use `APIError` for validation and fraud-blocking flows.

## Database

- Prefer typed `select` projections and return safe DTOs.
- Schema conventions (UUIDv7 keys, timestamps, indexes) are in `.claude/skills/db-migration/SKILL.md`.

## Security

- Use `timingSafeEqual` for credential comparison, as in `src/middleware/api-key.middleware.ts`.
- Keep the Basic Auth middleware on every internal API route.

## Comments

Constraint 16 in `AGENTS.md`. Prefer clear names over a comment.

## Tests

- Name test files `*.test.ts` and place them next to the code in `src/`.
- Bun's test runner: `bun test`, `bun test path/to/file.test.ts`, `bun test -t "name"`.
- The fast suite must stay hermetic: no network, no database, no real secrets.
- A test that needs Postgres is named `*.db.test.ts` and skips unless `TEST_DATABASE_URL` is set, so it skips in CI.
  To run it: start `docker-compose.dev.yml`, run `bun run push` against it, then run `bun run test` with
  `TEST_DATABASE_URL` pointing at it.

## Markdown

`.markdownlint.json` holds the lint config.

- ATX headers only (`#`, `##`, `###`).
- One blank line between a header and the text that follows.
- `-` for list bullets.
- Short, direct sentences. State each fact once per document.
