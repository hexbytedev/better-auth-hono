# 0003: `push` for schema updates

Status: Accepted (commits `30ed482` and `8ca1f7c`, 2026-07-10; `migrate` removed 2026-12-07).

## Decision

Deployments set up and update the database schema with `drizzle-kit push` (the image's `push` command, or
`bun run push`). `bun run generate` is optional. The image has no `migrate` command.

## Why

- `push` compares `src/db/schema.ts` with the live database, so it works on an empty database and on every
  later version, with no extra step for the developer.
- `generate` is optional, so the SQL files in `drizzle/` can lag behind the schema. `migrate` applies only those
  files and would miss a change that was never generated.

## Rejected alternative

`generate` on every schema change plus `migrate` on deploy. It gives a reviewed SQL history and a non-interactive
deploy, but needs the discipline to generate every change.

## Consequences

- A change that can affect existing data makes `push` prompt, so it needs a TTY (README, "Deploy with Docker").
- `drizzle/` is a local history for review only; the image does not contain it.
