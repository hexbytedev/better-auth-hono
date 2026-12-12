import { describe, expect, test } from "bun:test";

const authPath = new URL("./auth.ts", import.meta.url).pathname;

const baseEnv: Record<string, string> = {
	BETTER_AUTH_SERVER_URL: "http://localhost:8558",
	BETTER_AUTH_SECRET: "account-deletion-test-secret-with-enough-length",
	BETTER_AUTH_RP_ID: "localhost",
	BETTER_AUTH_RP_NAME: "Account Deletion Test",
	ALLOWED_ORIGINS: "http://localhost:3000",
	DATABASE_URL: "postgres://postgres:postgres@127.0.0.1:1/unused",
	RESEND_API_KEY: "re_test_account_deletion",
	EMAIL_FROM: "no-reply@example.com",
	TOKEN_EXPIRATION_SECONDS: "3600",
	JWT_EXPIRATION_TIME: "1h",
	EMAIL_PASSWORD_ENABLED: "true",
	EMAIL_OTP_ENABLED: "false",
	OTP_EXPIRATION_SECONDS: "300",
	CROSS_SUBDOMAIN_COOKIES_ENABLED: "false",
	COOKIE_SAME_SITE: "lax",
	COOKIE_SECURE: "false",
	COOKIE_HTTP_ONLY: "true",
	COOKIE_PARTITIONED: "false",
	NODE_ENV: "test",
	BETTER_AUTH_TELEMETRY: "0",
	// The rate limiter reads the database; this test has none, and it is not what is under test.
	RATE_LIMIT_ENABLED: "false",
};

// Runs in a child process so each flag value is read at import time, as in production.
async function routeStatus(
	flag: string | undefined,
	path: string,
	method: string,
): Promise<number> {
	const env: Record<string, string> = { ...baseEnv };
	if (flag !== undefined) env.ENABLE_ACCOUNT_DELETION = flag;
	const url = `http://localhost:8558/api/auth${path}`;
	const script = `
		const { auth } = await import(${JSON.stringify(authPath)});
		const res = await auth.handler(
			new Request(${JSON.stringify(url)}, {
				method: ${JSON.stringify(method)},
				headers: { "content-type": "application/json" },
				body: "{}",
			}),
		);
		console.log(res.status);
	`;
	const proc = Bun.spawn([process.execPath, "-e", script], { env, stdout: "pipe", stderr: "pipe" });
	const out = await new Response(proc.stdout).text();
	await proc.exited;
	return Number(out.trim().split("\n").at(-1));
}

describe("ENABLE_ACCOUNT_DELETION", () => {
	test("is off when unset: the delete route answers 404", async () => {
		expect(await routeStatus(undefined, "/delete-user", "POST")).toBe(404);
	});

	test("is off: the confirmation callback does not exist either", async () => {
		expect(await routeStatus("false", "/delete-user/callback", "GET")).toBe(404);
	});

	test("is off for any value other than true", async () => {
		expect(await routeStatus("false", "/delete-user", "POST")).toBe(404);
		expect(await routeStatus("yes", "/delete-user", "POST")).toBe(404);
	});

	test("is on for true, any case: an anonymous request is refused, not missing", async () => {
		expect(await routeStatus("true", "/delete-user", "POST")).toBe(401);
		expect(await routeStatus("TRUE", "/delete-user", "POST")).toBe(401);
	});
});
