import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";

const EM_DASH = String.fromCharCode(0x2014);

// Checks for repo rules in AGENTS.md that are easy to break and easy to test.

// Tracked and new files, never ignored ones (.env*, node_modules/, dist/).
function repoFiles(): string[] {
	const out = Bun.spawnSync(["git", "ls-files", "--cached", "--others", "--exclude-standard"]);
	return out.stdout.toString().split("\n").filter(Boolean).filter(existsSync);
}

describe("repo rules", () => {
	test("no em dash in code, docs or config (AGENTS.md constraint 12)", () => {
		const textFile = /(\.(md|ts|sh|json|hbs|yml)|\.env\.sample|Dockerfile)$/;
		const hits: string[] = [];
		for (const file of repoFiles().filter((f) => textFile.test(f))) {
			readFileSync(file, "utf8")
				.split("\n")
				.forEach((line, i) => {
					if (line.includes(EM_DASH)) hits.push(`${file}:${i + 1}`);
				});
		}
		// Fix: use a comma, colon, semicolon, parentheses or a new sentence.
		expect(hits).toEqual([]);
	});

	test("every env var read in src/ is documented in .env.sample (AGENTS.md constraint 13)", () => {
		// Set by the runtime, or read only to report that it is ignored or replaced.
		const notDocumented = new Set([
			"NODE_ENV",
			"SENTRY_SEND_DEFAULT_PII",
			"RATE_LIMIT_WINDOW",
			"RATE_LIMIT_MAX",
		]);
		const read =
			/(?:requireEnv|envWithDefault|optionalEnv)\(\s*"([A-Z0-9_]+)"|process\.env\.([A-Z0-9_]+)|process\.env\["([A-Z0-9_]+)"\]/g;

		const used = new Set<string>();
		for (const file of repoFiles().filter((f) => /^src\/.*(?<!\.test)\.ts$/.test(f))) {
			for (const m of readFileSync(file, "utf8").matchAll(read)) {
				const name = m[1] ?? m[2] ?? m[3];
				if (name && !notDocumented.has(name)) used.add(name);
			}
		}

		const sample = readFileSync(".env.sample", "utf8");
		const documented = new Set([...sample.matchAll(/^#?\s*([A-Z][A-Z0-9_]+)=/gm)].map((m) => m[1]));
		const missing = [...used].filter((name) => !documented.has(name)).sort();
		// Fix: add each missing var to .env.sample (see .claude/skills/add-env-var/SKILL.md).
		expect(missing).toEqual([]);
	});
});
