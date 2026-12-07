import { describe, expect, test } from "bun:test";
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
				"-e",
				`const c = await import("./src/config/app.config.ts");
				 const { checkEnv } = await import("./src/lib/env.ts");
				 checkEnv();
				 console.log(JSON.stringify({ expires: c.SESSION_EXPIRES_IN ?? null, update: c.SESSION_UPDATE_AGE ?? null }));`,
			],
			{
				cwd: `${import.meta.dir}/../..`,
				env: { ...process.env, ALLOWED_ORIGINS: "http://localhost:3000", ...env },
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

	test("unset values stay unset so Better Auth defaults apply", async () => {
		const result = await startWith({ SESSION_EXPIRES_IN: "", SESSION_UPDATE_AGE: "" });
		expect(result.ok).toBe(true);
		expect(result.output).toContain('{"expires":null,"update":null}');
	});

	test("a short SESSION_EXPIRES_IN works when SESSION_UPDATE_AGE is also set", async () => {
		const result = await startWith({ SESSION_EXPIRES_IN: "2H", SESSION_UPDATE_AGE: "1H" });
		expect(result.ok).toBe(true);
		expect(result.output).toContain('"expires":7200,"update":3600');
	});

	test("a short SESSION_EXPIRES_IN alone is refused, naming the update age to set", async () => {
		const result = await startWith({ SESSION_EXPIRES_IN: "2H", SESSION_UPDATE_AGE: "" });
		expect(result.ok).toBe(false);
		expect(result.output).toContain(
			"SESSION_UPDATE_AGE (86400s) must not be longer than SESSION_EXPIRES_IN (7200s)",
		);
		expect(result.output).toContain("1 environment value is invalid");
	});

	test("a malformed value stops the start with a clear message", async () => {
		const result = await startWith({ SESSION_EXPIRES_IN: "400D", SESSION_UPDATE_AGE: "" });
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
