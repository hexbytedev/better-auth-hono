import { describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { invalidEnvMessages } from "../lib/env";
import { parseDuration, parseMaxFailures, parseNumber, parseRateLimit } from "./app.config";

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

describe("parseNumber", () => {
	const quiet = () => spyOn(console, "warn").mockImplementation(() => {});

	test("returns the parsed value, or the default when empty", () => {
		expect(parseNumber("20", 100, { min: 1 })).toBe(20);
		expect(parseNumber(" 20 ", 100, { min: 1 })).toBe(20);
		expect(parseNumber(undefined, 100, { min: 1 })).toBe(100);
		expect(parseNumber("  ", 100, { min: 1 })).toBe(100);
	});

	test("falls back to the default and warns on a value that is not a number", () => {
		const warn = quiet();
		try {
			expect(parseNumber("abc", 100, { min: 1, name: "TEST_NUMBER" })).toBe(100);
			expect(warn.mock.calls[0][0]).toBe('Invalid TEST_NUMBER: "abc". Using default: 100');
		} finally {
			warn.mockRestore();
		}
	});

	test("falls back to the default and warns on an out-of-range value", () => {
		const warn = quiet();
		try {
			expect(parseNumber("0", 100, { min: 1, name: "TEST_NUMBER" })).toBe(100);
			expect(parseNumber("-5", 100, { min: 1, name: "TEST_NUMBER" })).toBe(100);
			expect(parseNumber("11", 100, { min: 1, max: 10, name: "TEST_NUMBER" })).toBe(100);
			expect(warn).toHaveBeenCalledTimes(3);
		} finally {
			warn.mockRestore();
		}
	});
});

describe("parseRateLimit", () => {
	test("returns undefined when the value is empty", () => {
		expect(parseRateLimit(undefined)).toBeUndefined();
		expect(parseRateLimit("   ")).toBeUndefined();
	});

	test("reads requests per second, minute, hour, day or week, case-insensitively", () => {
		expect(parseRateLimit("100M")).toEqual({ max: 100, window: 60 });
		expect(parseRateLimit("100m")).toEqual({ max: 100, window: 60 });
		expect(parseRateLimit("5s")).toEqual({ max: 5, window: 1 });
		expect(parseRateLimit("100h")).toEqual({ max: 100, window: 3600 });
		expect(parseRateLimit("1000D")).toEqual({ max: 1000, window: 86400 });
		expect(parseRateLimit("5000w")).toEqual({ max: 5000, window: 604800 });
		expect(parseRateLimit(" 20 M ")).toEqual({ max: 20, window: 60 });
	});

	test("reports malformed values, a missing unit and a count below 1", () => {
		const before = invalidEnvMessages().length;
		const values = [
			"100",
			"M",
			"100X",
			"100/1M",
			"100MM",
			"1.5M",
			"-5M",
			"0M",
			"99999999999999999999M",
		];
		for (const value of values) {
			expect(parseRateLimit(value)).toBeUndefined();
		}
		const added = invalidEnvMessages().slice(before);
		expect(added).toHaveLength(values.length);
		expect(added[0]).toBe(
			'RATE_LIMIT="100" is not a rate limit. Use a number of requests of 1 or more followed by S, M, H, D or W, such as 100M for 100 per minute.',
		);
	});
});

describe("rate limit settings at startup", () => {
	// Runs the real config and the real checkEnv() in a fresh process.
	async function startWith(env: Record<string, string>) {
		const proc = Bun.spawn(
			[
				"bun",
				"--no-env-file",
				"-e",
				`const c = await import("./src/config/app.config.ts");
				 const { checkEnv } = await import("./src/lib/env.ts");
				 checkEnv();
				 console.log(JSON.stringify({ enabled: c.RATE_LIMIT_ENABLED, max: c.RATE_LIMIT_MAX, window: c.RATE_LIMIT_WINDOW }));`,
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

	test("unset: rate limiting is on with 100 requests per minute", async () => {
		const result = await startWith({});
		expect(result.ok).toBe(true);
		expect(result.output).toContain('{"enabled":true,"max":100,"window":60}');
	});

	test('RATE_LIMIT sets both values, and only "false" turns rate limiting off', async () => {
		const on = await startWith({ RATE_LIMIT: "5h" });
		expect(on.output).toContain('{"enabled":true,"max":5,"window":3600}');
		const off = await startWith({ RATE_LIMIT: "5h", RATE_LIMIT_ENABLED: " FALSE " });
		expect(off.output).toContain('{"enabled":false,"max":5,"window":3600}');
		const other = await startWith({ RATE_LIMIT_ENABLED: "no" });
		expect(other.output).toContain('"enabled":true');
	});

	test("an invalid RATE_LIMIT stops the start", async () => {
		const result = await startWith({ RATE_LIMIT: "100" });
		expect(result.ok).toBe(false);
		expect(result.output).toContain('RATE_LIMIT="100" is not a rate limit');
	});

	test("the replaced vars stop the start, with the RATE_LIMIT value that keeps the limit", async () => {
		const both = await startWith({ RATE_LIMIT_WINDOW: "3600", RATE_LIMIT_MAX: "10" });
		expect(both.ok).toBe(false);
		expect(both.output).toContain(
			"RATE_LIMIT_WINDOW and RATE_LIMIT_MAX are replaced by RATE_LIMIT. Remove them. To keep the current limit, set RATE_LIMIT=10H.",
		);
		const one = await startWith({ RATE_LIMIT_MAX: "10" });
		expect(one.output).toContain(
			"RATE_LIMIT_MAX is replaced by RATE_LIMIT. Remove it. To keep the current limit, set RATE_LIMIT=10M.",
		);
	});

	test("a replaced window with no exact unit is refused and named", async () => {
		const result = await startWith({ RATE_LIMIT_WINDOW: "30", RATE_LIMIT_MAX: "10" });
		expect(result.ok).toBe(false);
		expect(result.output).toContain(
			"RATE_LIMIT_WINDOW=30 has no exact RATE_LIMIT form: choose a limit per second, minute, hour, day or week.",
		);
	});

	test("with RATE_LIMIT already set, a replaced var is still refused, without a suggestion", async () => {
		const result = await startWith({ RATE_LIMIT: "10M", RATE_LIMIT_MAX: "10" });
		expect(result.ok).toBe(false);
		expect(result.output).toContain("RATE_LIMIT_MAX is replaced by RATE_LIMIT. Remove it.\n");
	});
});

describe("parseMaxFailures", () => {
	test("returns 3 when empty, or the whole number given", () => {
		expect(parseMaxFailures(undefined)).toBe(3);
		expect(parseMaxFailures("  ")).toBe(3);
		expect(parseMaxFailures(" 5 ")).toBe(5);
		expect(parseMaxFailures("1")).toBe(1);
		expect(parseMaxFailures("100")).toBe(100);
	});

	test("reports values that are not a whole number from 1 to 100", () => {
		const before = invalidEnvMessages().length;
		const values = ["0", "101", "-1", "1.5", "3x", "abc", "1e2"];
		for (const value of values) parseMaxFailures(value);
		const added = invalidEnvMessages().slice(before);
		expect(added).toHaveLength(values.length);
		expect(added[0]).toBe('BASIC_AUTH_MAX_FAILURES="0" must be a whole number from 1 to 100.');
	});
});

describe("Basic Auth lockout settings at startup", () => {
	// Runs the real config and the real checkEnv() in a fresh process.
	async function startWith(env: Record<string, string>) {
		const proc = Bun.spawn(
			[
				"bun",
				"--no-env-file",
				"-e",
				`const c = await import("./src/config/app.config.ts");
				 const { checkEnv } = await import("./src/lib/env.ts");
				 checkEnv();
				 console.log(JSON.stringify({ failures: c.BASIC_AUTH_MAX_FAILURES, cooldown: c.BASIC_AUTH_COOLDOWN }));`,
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

	test("unset: 3 wrong logins and a 15 minute cooldown", async () => {
		const result = await startWith({});
		expect(result.ok).toBe(true);
		expect(result.output).toContain('{"failures":3,"cooldown":900}');
	});

	test("set values are used; the cooldown takes the session duration format", async () => {
		const result = await startWith({ BASIC_AUTH_MAX_FAILURES: "5", BASIC_AUTH_COOLDOWN: "1h" });
		expect(result.ok).toBe(true);
		expect(result.output).toContain('{"failures":5,"cooldown":3600}');
	});

	test("an invalid failure count stops the start", async () => {
		const result = await startWith({ BASIC_AUTH_MAX_FAILURES: "0" });
		expect(result.ok).toBe(false);
		expect(result.output).toContain('BASIC_AUTH_MAX_FAILURES="0" must be a whole number');
	});

	test("an invalid or out-of-range cooldown stops the start", async () => {
		const bad = await startWith({ BASIC_AUTH_COOLDOWN: "15X" });
		expect(bad.ok).toBe(false);
		expect(bad.output).toContain('BASIC_AUTH_COOLDOWN="15X" is not a duration');
		const long = await startWith({ BASIC_AUTH_COOLDOWN: "2D" });
		expect(long.ok).toBe(false);
		expect(long.output).toContain("outside the allowed range of 1M to 1D");
		const short = await startWith({ BASIC_AUTH_COOLDOWN: "30" });
		expect(short.ok).toBe(false);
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
