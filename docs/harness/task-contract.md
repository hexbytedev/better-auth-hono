# Task contract

Read this before you start a task that touches several files or takes more than one session.

Copy the template into the task description, the pull request, or a scratch note, and fill it in before you write
code. Keep one task active at a time. Finish and verify it before you start the next. Do not refactor unrelated
code on the way.

## Template

```markdown
## Goal

One or two sentences: what changes for the user or operator.

## Done when

- [ ] bun run check
- [ ] <task-specific check, for example a new test name or a curl call and its expected answer>

## In scope

- <files or directories this task may change>

## Must not change

- <files, APIs or behaviors that must stay as they are>

## Stop and ask when

- a step needs a denied path (`.env*`, `node_modules/`, `dist/`)
- a database command is needed (`bun run push`, `bun run generate`)
- the change would alter a decision in `docs/decisions/`
- the same check fails twice after a fix attempt
```

## Example

```markdown
## Goal

Add `FOO_TIMEOUT_MS` so operators can tune the fraud API timeout.

## Done when

- [ ] bun run check
- [ ] `.env.sample` documents FOO_TIMEOUT_MS with its default

## In scope

- src/auth.ts, src/config/app.config.ts, .env.sample

## Must not change

- the fail-closed behavior of the email check
```
