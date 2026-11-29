import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { ErrorEvent } from "@sentry/bun";
import { DrizzleQueryError } from "drizzle-orm/errors";
import { ERROR_CODES } from "./error-codes";
import { logServerWarning, reportServerError } from "./error-reporting";
import { EmailSendError, UpstreamHttpError } from "./errors";
import { safeId, safePath, scrubText } from "./scrub";
import { scrubEvent } from "./sentry";

describe("scrub", () => {
	test("scrubText removes emails, IPs, credentials and query strings", () => {
		const text = scrubText(
			"user jane.doe@example.com from 203.0.113.7 and 2001:db8:85a3:0:0:8a2e:370:7334 " +
				"Bearer abc.def Basic dXNlcjpwYXNz postgres://app:s3cret@db:5432/auth " +
				"https://deghost.example/email/jane%40example.com?x=1 eyJhbGciOi.eyJzdWIi.sig",
		);
		expect(text).not.toContain("jane");
		expect(text).not.toContain("203.0.113.7");
		expect(text).toContain("203.0.x.x");
		expect(text).not.toContain("8a2e");
		expect(text).not.toContain("abc.def");
		expect(text).not.toContain("dXNlcjpwYXNz");
		expect(text).not.toContain("s3cret");
		expect(text).not.toContain("x=1");
		expect(text).not.toContain("eyJhbGciOi");
	});

	test("scrubText keeps ordinary messages and caps the length", () => {
		expect(scrubText("connect ECONNREFUSED at 12:30:45")).toBe("connect ECONNREFUSED at 12:30:45");
		expect(scrubText("x".repeat(20).repeat(30)).length).toBeLessThanOrEqual(301);
	});

	test("safePath keeps ID segments and drops emails, IPs and queries", () => {
		expect(safePath("https://api.github.com/user/emails?per_page=100")).toBe("/user/emails");
		expect(safePath("/email/jane%40example.com")).toBe("/email/:redacted");
		expect(safePath("/ip/203.0.113.7")).toBe("/ip/:redacted");
		expect(safePath("/api/users/id/0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b")).toBe(
			"/api/users/id/0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b",
		);
	});

	test("safeId redacts values that are not ID-like", () => {
		expect(safeId("validation_error")).toBe("validation_error");
		expect(safeId(42)).toBe("42");
		expect(safeId("jane@example.com")).toBe("[redacted]");
		expect(safeId("10.0.0.1")).toBe("[redacted]");
	});
});

describe("reportServerError / logServerWarning", () => {
	let errorSpy: ReturnType<typeof spyOn>;
	let warnSpy: ReturnType<typeof spyOn>;

	beforeEach(() => {
		errorSpy = spyOn(console, "error").mockImplementation(() => {});
		warnSpy = spyOn(console, "warn").mockImplementation(() => {});
	});
	afterEach(() => {
		errorSpy.mockRestore();
		warnSpy.mockRestore();
	});

	const lastLine = (spy: ReturnType<typeof spyOn>): string => String(spy.mock.calls.at(-1)?.[0]);

	test("an error line starts with the code and its description, with masked IDs", () => {
		reportServerError(1401, new Error("boom"), { email: "jane.doe@example.com" });
		expect(errorSpy).toHaveBeenCalledTimes(1);
		const line = lastLine(errorSpy);
		expect(line.startsWith(`[E1401] ${ERROR_CODES[1401]}`)).toBe(true);
		expect(line).toContain("Error: boom");
		expect(line).toContain("email=ja***@example.com");
		expect(line).not.toContain("jane.doe");
	});

	test("a Drizzle error never shows its query or parameters", () => {
		const cause = Object.assign(new Error("terminating connection"), {
			name: "DatabaseError",
			code: "57P01",
		});
		const error = new DrizzleQueryError(
			'select * from "users" where "email" = $1',
			["jane.doe@example.com"],
			cause,
		);
		reportServerError(1402, error, { userId: "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b" });
		const line = lastLine(errorSpy);
		expect(line).toContain("DatabaseError [57P01]: terminating connection");
		expect(line).not.toContain("select");
		expect(line).not.toContain("jane.doe");
	});

	test("service errors show service, path and status only", () => {
		reportServerError(1201, new UpstreamHttpError("github", "GET", "/user/emails", 401), {
			userId: "u1",
		});
		expect(lastLine(errorSpy)).toContain("github GET /user/emails -> HTTP 401");

		reportServerError(
			1304,
			new EmailSendError("verification", {
				name: "validation_error",
				message: "Invalid `to` field: jane@example.com",
				statusCode: 422,
			}),
		);
		const line = lastLine(errorSpy);
		expect(line).toContain("resend send verification -> HTTP 422 (validation_error)");
		expect(line).not.toContain("jane@example.com");
	});

	test("a parse error does not quote its input", () => {
		reportServerError(1107, new SyntaxError('Unexpected token j in "jane@example.com"'));
		expect(lastLine(errorSpy)).toContain("malformed input");
	});

	test("a warning starts with W and goes to console.warn", () => {
		logServerWarning(1503, undefined, { ip: "203.0.113.7" });
		expect(errorSpy).not.toHaveBeenCalled();
		const line = lastLine(warnSpy);
		expect(line.startsWith(`[W1503] ${ERROR_CODES[1503]}`)).toBe(true);
		expect(line).toContain("ip=203.0.x.x");
	});
});

describe("scrubEvent", () => {
	test("drops user, extra, headers, cookies, query and Drizzle query text", () => {
		const event = {
			type: undefined,
			user: { id: "1", email: "jane@example.com" },
			extra: { body: "secret" },
			request: {
				method: "POST",
				url: "https://auth.example.com/api/users/email?token=abc",
				headers: { authorization: "Basic dXNlcjpwYXNz" },
				cookies: { session: "s" },
				data: { email: "jane@example.com" },
			},
			exception: {
				values: [
					{
						type: "Error",
						value:
							'Failed query: select * from "users" where "email" = $1\nparams: jane@example.com',
						stacktrace: { frames: [{ filename: "a.ts", vars: { password: "x" } }] },
					},
				],
			},
		} as ErrorEvent;
		const result = scrubEvent(event);
		expect(result.user).toBeUndefined();
		expect(result.extra).toBeUndefined();
		expect(result.request).toEqual({ method: "POST", url: "/api/users/email" });
		expect(result.exception?.values?.[0]?.value).toBe(
			"database query failed (query and parameters removed)",
		);
		expect(result.exception?.values?.[0]?.stacktrace?.frames?.[0]?.vars).toBeUndefined();
	});
});

describe("error codes", () => {
	function sourceFiles(dir: string): string[] {
		return readdirSync(dir).flatMap((name) => {
			const path = join(dir, name);
			if (statSync(path).isDirectory()) return sourceFiles(path);
			return name.endsWith(".ts") && !name.endsWith(".test.ts") ? [path] : [];
		});
	}

	test("every code is used at exactly one call site", () => {
		const srcDir = join(import.meta.dir, "..");
		const sources = sourceFiles(srcDir)
			.filter((path) => !path.endsWith("error-codes.ts"))
			.map((path) => readFileSync(path, "utf8"))
			.join("\n");
		for (const code of Object.keys(ERROR_CODES)) {
			const uses = sources.match(new RegExp(`\\b${code}\\b`, "g"))?.length ?? 0;
			expect({ code, uses }).toEqual({ code, uses: 1 });
		}
	});
});
