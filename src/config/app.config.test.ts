import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { invalidEnvMessages } from "../lib/env";
import { parseDuration } from "./app.config";

const options = {
	min: 60,
	max: 365 * 86400,
	minLabel: "1M",
	maxLabel: "365D",
	name: "TEST_DURATION",
};

describe("parseDuration", () => {
	test("returns undefined when the value is empty", () => {
		expect(parseDuration(undefined, options)).toBeUndefined();
		expect(parseDuration("   ", options)).toBeUndefined();
	});

	test("accepts plain seconds and unit suffixes, case-insensitively", () => {
		expect(parseDuration("604800", options)).toBe(604800);
		expect(parseDuration("7D", options)).toBe(604800);
		expect(parseDuration("2w", options)).toBe(1209600);
		expect(parseDuration("12h", options)).toBe(43200);
		expect(parseDuration("100M", options)).toBe(6000);
	});

	test("treats a bare unit as one of that unit and allows spaces", () => {
		expect(parseDuration("W", options)).toBe(604800);
		expect(parseDuration("H", options)).toBe(3600);
		expect(parseDuration(" 12 H ", options)).toBe(43200);
	});

	test("reports malformed values and returns undefined", () => {
		const before = invalidEnvMessages().length;
		for (const value of ["abc", "100-M", "7X", "1.5D", "7DD"]) {
			expect(parseDuration(value, options)).toBeUndefined();
		}
		const added = invalidEnvMessages().slice(before);
		expect(added).toHaveLength(5);
		expect(added[0]).toContain('TEST_DURATION="abc" is not a duration');
	});

	test("reports out-of-range values with human-readable limits", () => {
		const before = invalidEnvMessages().length;
		expect(parseDuration("30", options)).toBeUndefined();
		expect(parseDuration("366D", options)).toBeUndefined();
		expect(parseDuration("0D", options)).toBeUndefined();
		expect(parseDuration("99999999999999999999W", options)).toBeUndefined();
		const added = invalidEnvMessages().slice(before);
		expect(added).toHaveLength(4);
		expect(added[1]).toContain("outside the allowed range of 1M to 365D");
	});
});

describe("session settings at startup", () => {
	// Runs the real config and the real checkEnv() in a fresh process, so the
	// module-load checks and the exit behaviour are both exercised.
	async function startWith(env: Record<string, string>) {
		const proc = Bun.spawn(
			[
				"bun",
				"--no-env-file",
				"-e",
				`const c = await import("./src/config/app.config.ts");
				 const { checkEnv } = await import("./src/lib/env.ts");
				 checkEnv();
				 console.log(JSON.stringify({ expires: c.SESSION_EXPIRES_IN ?? null, update: c.SESSION_UPDATE_AGE ?? null, fresh: c.SESSION_FRESH_AGE ?? null }));`,
			],
			{
				cwd: `${import.meta.dir}/../..`,
				env: {
					PATH: process.env.PATH ?? "",
					HOME: process.env.HOME ?? "",
					ALLOWED_ORIGINS: "http://localhost:3000",
					...env,
				},
				stdout: "pipe",
				stderr: "pipe",
			},
		);
		const [stdout, stderr, code] = await Promise.all([
			new Response(proc.stdout).text(),
			new Response(proc.stderr).text(),
			proc.exited,
		]);
		return { ok: code === 0, output: stdout + stderr };
	}

	const all = (expires: string, update: string, fresh: string) => ({
		SESSION_EXPIRES_IN: expires,
		SESSION_UPDATE_AGE: update,
		SESSION_FRESH_AGE: fresh,
	});

	test("all three empty: Better Auth defaults apply", async () => {
		const result = await startWith(all("", "", ""));
		expect(result.ok).toBe(true);
		expect(result.output).toContain('{"expires":null,"update":null,"fresh":null}');
	});

	test("all three set with valid values start with those values", async () => {
		const result = await startWith(all("12H", "6H", "1D"));
		expect(result.ok).toBe(true);
		expect(result.output).toContain('{"expires":43200,"update":21600,"fresh":86400}');
	});

	test("update age equal to expiry is refused, because an active session would expire", async () => {
		const result = await startWith(all("12H", "12H", "1D"));
		expect(result.ok).toBe(false);
		expect(result.output).toContain(
			'SESSION_UPDATE_AGE="12H" must be shorter than SESSION_EXPIRES_IN="12H"',
		);
	});

	test("update age just below expiry is allowed", async () => {
		const result = await startWith(all("12H", "11H", "1D"));
		expect(result.ok).toBe(true);
	});

	test("whitespace-only values count as empty, so a partial set is still refused", async () => {
		const result = await startWith(all("12H", "6H", "   "));
		expect(result.ok).toBe(false);
		expect(result.output).toContain("Missing: SESSION_FRESH_AGE.");
	});

	test("the missing variables are named when only some are set", async () => {
		const result = await startWith(all("12H", "", ""));
		expect(result.output).toContain("Missing: SESSION_UPDATE_AGE, SESSION_FRESH_AGE.");
	});

	test("update age longer than expiry is refused, showing the values as typed", async () => {
		const result = await startWith(all("12H", "13h", "1D"));
		expect(result.ok).toBe(false);
		expect(result.output).toContain(
			'SESSION_UPDATE_AGE="13h" must be shorter than SESSION_EXPIRES_IN="12H"',
		);
	});

	test("fresh age has no fixed relation to the other two (shorter and longer both start)", async () => {
		expect((await startWith(all("12H", "6H", "30M"))).ok).toBe(true);
		expect((await startWith(all("12H", "6H", "7D"))).ok).toBe(true);
	});

	test("only one of the three set is refused, whichever it is", async () => {
		for (const env of [all("12H", "", ""), all("", "6H", ""), all("", "", "1D")]) {
			const result = await startWith(env);
			expect(result.ok).toBe(false);
			expect(result.output).toContain(
				"Set all of SESSION_EXPIRES_IN, SESSION_UPDATE_AGE, SESSION_FRESH_AGE",
			);
		}
	});

	test("two of the three set is refused", async () => {
		const result = await startWith(all("12H", "6H", ""));
		expect(result.ok).toBe(false);
		expect(result.output).toContain("Set all of");
	});

	test("a malformed value is refused with the variable name", async () => {
		const result = await startWith(all("12H", "6H", "abc"));
		expect(result.ok).toBe(false);
		expect(result.output).toContain('SESSION_FRESH_AGE="abc" is not a duration');
	});

	test("an out-of-range value is refused", async () => {
		const result = await startWith(all("12H", "6H", "400D"));
		expect(result.ok).toBe(false);
		expect(result.output).toContain("outside the allowed range of 1M to 365D");
	});
});

describe("ALLOWED_ORIGINS at startup", () => {
	// Imports auth with nothing set. The unset origin list must be reported with the other
	// missing vars by checkEnv(), not thrown earlier at module load.
	async function importAuthWith(env: Record<string, string>) {
		const proc = Bun.spawn(
			[
				"bun",
				"--no-env-file",
				"-e",
				`const { checkEnv } = await import("./src/lib/env.ts");
				 await import("./src/auth.ts");
				 checkEnv();`,
			],
			{
				cwd: `${import.meta.dir}/../..`,
				env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", ...env },
				stdout: "pipe",
				stderr: "pipe",
			},
		);
		const [stdout, stderr, code] = await Promise.all([
			new Response(proc.stdout).text(),
			new Response(proc.stderr).text(),
			proc.exited,
		]);
		return { code, output: stdout + stderr };
	}

	test("an unset ALLOWED_ORIGINS is listed with the other missing vars", async () => {
		const result = await importAuthWith({});
		expect(result.code).toBe(1);
		expect(result.output).toContain("· ALLOWED_ORIGINS");
		expect(result.output).toContain("· BETTER_AUTH_SECRET");
		expect(result.output).not.toContain("must contain at least one");
	});

	test("a set ALLOWED_ORIGINS with no valid origin is reported as invalid", async () => {
		const result = await importAuthWith({ ALLOWED_ORIGINS: "not-an-origin" });
		expect(result.code).toBe(1);
		expect(result.output).toContain("ALLOWED_ORIGINS has no valid origin");
	});
});

describe("reading .env", () => {
	// Bun's own .env loading is disabled, so the values can only come from the
	// dotenv/config import inside app.config.ts. It must not depend on who imports it first.
	test("app.config reads SESSION_* from .env in the working directory", async () => {
		const dir = mkdtempSync(join(tmpdir(), "app-config-env-"));
		try {
			writeFileSync(
				join(dir, ".env"),
				"ALLOWED_ORIGINS=http://localhost:3000\nSESSION_EXPIRES_IN=2D\nSESSION_UPDATE_AGE=1D\nSESSION_FRESH_AGE=3D\n",
			);
			const configPath = join(import.meta.dir, "app.config.ts");
			const proc = Bun.spawn(
				[
					"bun",
					"--no-env-file",
					"-e",
					`const c = await import(${JSON.stringify(configPath)}); console.log(JSON.stringify({ expires: c.SESSION_EXPIRES_IN, update: c.SESSION_UPDATE_AGE, fresh: c.SESSION_FRESH_AGE }));`,
				],
				{
					cwd: dir,
					env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "" },
					stdout: "pipe",
					stderr: "pipe",
				},
			);
			const stdout = await new Response(proc.stdout).text();
			expect(await proc.exited).toBe(0);
			expect(stdout).toContain('{"expires":172800,"update":86400,"fresh":259200}');
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
