# CLAUDE.md

@AGENTS.md

## Claude Code notes

- The skills in `.claude/skills/` load on demand. The topic table in `AGENTS.md` says when each one applies.
- `.claude/settings.json` denies reads of `.env` files, `node_modules/` and `dist/`, and denies edits to `dist/`. It
  asks before `bun run build` and the Drizzle commands. If a call is denied, do not work around it with another
  tool; ask the user.
- `templates/email/CLAUDE.md` loads the email template rules when you work in that directory.
