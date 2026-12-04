import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Hono } from "hono";

// The middleware reads its env at module load, so set it before importing. The
// query suffix loads a separate module instance: the smoke test imports the same
// file with Basic Auth disabled, and bun test shares one module registry.
const ENV = { API_AUTH_USER: "test-user", API_AUTH_PASSWORD: "test-pass-123" } as const;
const original = new Map<string, string | undefined>();

let app: Hono;

function basic(user: string, pass: string): Record<string, string> {
	return { Authorization: `Basic ${Buffer.from(`${user}:${pass}`).toString("base64")}` };
}

beforeAll(async () => {
	for (const [key, value] of Object.entries(ENV)) {
		original.set(key, process.env[key]);
		process.env[key] = value;
	}
	original.set("API_ALLOWED_IPS", process.env.API_ALLOWED_IPS);
	delete process.env.API_ALLOWED_IPS;

	const { validateBasicAuth } = await import("./api-key.middleware.ts?basic-auth-test");
	app = new Hono();
	app.get("/protected", validateBasicAuth, (c) => c.json({ ok: true }));
});

afterAll(() => {
	for (const [key, value] of original) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
});

describe("validateBasicAuth", () => {
	test("accepts the configured credentials", async () => {
		const res = await app.request("/protected", {
			headers: basic(ENV.API_AUTH_USER, ENV.API_AUTH_PASSWORD),
		});
		expect(res.status).toBe(200);
	});

	test("rejects a wrong password, a wrong user, and a missing header", async () => {
		const wrongPass = await app.request("/protected", {
			headers: basic(ENV.API_AUTH_USER, "nope"),
		});
		const wrongUser = await app.request("/protected", {
			headers: basic("nope", ENV.API_AUTH_PASSWORD),
		});
		const missing = await app.request("/protected");
		expect([wrongPass.status, wrongUser.status, missing.status]).toEqual([401, 401, 401]);
	});

	test("rejects prefixes and extensions of the real credentials", async () => {
		const pass = ENV.API_AUTH_PASSWORD;
		const cases = [
			basic(ENV.API_AUTH_USER, pass.slice(0, -1)), // prefix of the password
			basic(ENV.API_AUTH_USER, `${pass}4`), // password plus one character
			basic(ENV.API_AUTH_USER, ""), // empty password
			basic(ENV.API_AUTH_USER.slice(0, -1), pass), // prefix of the username
		];
		const statuses = await Promise.all(
			cases.map(async (headers) => (await app.request("/protected", { headers })).status),
		);
		expect(statuses).toEqual([401, 401, 401, 401]);
	});

	test("rejecting wrong credentials stays cheap (no slow KDF on the request path)", async () => {
		// Each rejection runs before authentication on the event loop. A slow hash
		// such as scrypt (about 60 ms per request) let anyone stall the whole server.
		// 200 rejections took about 25 s with scrypt; with the direct constant-time
		// compare they take a few ms.
		const start = performance.now();
		for (let i = 0; i < 200; i++) {
			await app.request("/protected", { headers: basic("attacker", `guess-${i}`) });
		}
		expect(performance.now() - start).toBeLessThan(2000);
	});
});
