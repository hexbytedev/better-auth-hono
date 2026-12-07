# Harness docs

Read this when you plan a task, log a failure, or change the harness itself (checks, rules, instruction files).

The harness is everything around the code that helps an agent work safely: `AGENTS.md`, the skills, the deny rules
in `.claude/settings.json`, `bun run check` with `src/repo-rules.test.ts`, and the files below.

| File | Purpose |
| --- | --- |
| `task-contract.md` | Template to fill in before a task that touches several files. |
| `failure-log.md` | Every agent failure or rework, the layer that caused it, and the fix. |
| `capabilities.md` | Each behavior of the server and the test that proves it. Rows without a test are the test backlog. |
| `quality.md` | Weak areas, rules with an expiry, and the monthly cleanup. |
