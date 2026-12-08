import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	spyOn,
	test,
} from "bun:test";
import { Hono } from "hono";

// The middleware reads its env at module load, so set it before importing. The
// query suffix loads a separate module instance: the smoke test imports the same
// file with Basic Auth disabled, and bun test shares one module registry.
const ENV = { API_AUTH_USER: "test-user", API_AUTH_PASSWORD: "test-pass-123" } as const;
const original = new Map<string, string | undefined>();

let app: Hono;
let warnSpy: ReturnType<typeof spyOn<Console, "warn">>;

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

	// A variable specifier stops tsc from resolving the query suffix.
	const specifier = "./api-key.middleware.ts?basic-auth-test";
	const { validateBasicAuth }: typeof import("./api-key.middleware") = await import(specifier);
	app = new Hono();
	app.get("/protected", validateBasicAuth, (c) => c.json({ ok: true }));
});

afterAll(() => {
	for (const [key, value] of original) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
});

// Each rejected login logs W1503. Capture it so the test output stays clean and
// the warning itself is checked.
beforeEach(() => {
	warnSpy = spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
	warnSpy.mockRestore();
});

function w1503Count(): number {
	return warnSpy.mock.calls.filter(([line]) => String(line).startsWith("[W1503]")).length;
}

describe("validateBasicAuth", () => {
	test("accepts the configured credentials", async () => {
		const res = await app.request("/protected", {
			headers: basic(ENV.API_AUTH_USER, ENV.API_AUTH_PASSWORD),
		});
		expect(res.status).toBe(200);
		expect(w1503Count()).toBe(0);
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
		// A missing header is not a failed login, so only the two wrong logins warn.
		expect(w1503Count()).toBe(2);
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
		expect(w1503Count()).toBe(4);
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
		expect(w1503Count()).toBe(200);
	});
});

describe("getClientIP", () => {
	// A separate module instance, because TRUSTED_PROXIES is read at module load.
	const PROXY_V4 = "10.0.0.1";
	const PROXY_V6 = "2001:db8:ffff::5";
	let ipApp: Hono;

	beforeAll(async () => {
		original.set("TRUSTED_PROXIES", process.env.TRUSTED_PROXIES);
		process.env.TRUSTED_PROXIES = `${PROXY_V4}, 2001:db8:ffff::/48`;

		const specifier = "./api-key.middleware.ts?client-ip-test";
		const { getClientIP }: typeof import("./api-key.middleware") = await import(specifier);
		ipApp = new Hono();
		ipApp.get("/ip", (c) => c.text(getClientIP(c)));
	});

	// getConnInfo from hono/bun reads the TCP address from env.requestIP, which
	// Bun.serve passes in production. Null stands for no socket information.
	async function clientIP(socket: string | null, headers: Record<string, string> = {}) {
		const env = {
			requestIP: () => (socket === null ? null : { address: socket, family: "", port: 40000 }),
		};
		return (await ipApp.request("/ip", { headers }, env)).text();
	}

	function w1501Count(): number {
		return warnSpy.mock.calls.filter(([line]) => String(line).startsWith("[W1501]")).length;
	}

	test("a direct client gets its socket address; forwarded headers are ignored", async () => {
		const headers = { "X-Real-IP": "198.51.100.1", "X-Forwarded-For": "198.51.100.2" };
		expect(await clientIP("203.0.113.9", headers)).toBe("203.0.113.9");
		expect(await clientIP("2001:db8:1::9", headers)).toBe("2001:db8:1::9");
	});

	test("a trusted proxy's X-Real-IP is used, over IPv4 and IPv6", async () => {
		expect(await clientIP(PROXY_V4, { "X-Real-IP": "198.51.100.1" })).toBe("198.51.100.1");
		expect(await clientIP(PROXY_V6, { "X-Real-IP": "2001:db8:2::1" })).toBe("2001:db8:2::1");
		// The proxy itself may connect over an IPv4-mapped IPv6 socket.
		expect(await clientIP(`::ffff:${PROXY_V4}`, { "X-Real-IP": "198.51.100.1" })).toBe(
			"198.51.100.1",
		);
	});

	test("without X-Real-IP, a trusted proxy's first X-Forwarded-For entry is used", async () => {
		const headers = { "X-Forwarded-For": "198.51.100.3, 10.0.0.7" };
		expect(await clientIP(PROXY_V4, headers)).toBe("198.51.100.3");
	});

	test("IPv6 is written in one form, and IPv4-mapped IPv6 becomes IPv4", async () => {
		expect(await clientIP("2001:0DB8:0000:0000:0000:0000:0000:0001")).toBe("2001:db8::1");
		expect(await clientIP("::ffff:203.0.113.9")).toBe("203.0.113.9");
		expect(await clientIP("::FFFF:203.0.113.9")).toBe("203.0.113.9");
		// The hex form of ::ffff:127.0.0.1. Stripping the prefix as text gave "7f00:1".
		expect(await clientIP(PROXY_V4, { "X-Real-IP": "::ffff:7f00:1" })).toBe("127.0.0.1");
	});

	test("a port after the address is dropped", async () => {
		expect(await clientIP(PROXY_V4, { "X-Real-IP": "198.51.100.1:5678" })).toBe("198.51.100.1");
		expect(await clientIP(PROXY_V4, { "X-Real-IP": "[2001:db8::1]:5678" })).toBe("2001:db8::1");
		expect(await clientIP(PROXY_V4, { "X-Forwarded-For": "[2001:db8::2]" })).toBe("2001:db8::2");
	});

	test("a proxy header that is not an IP counts as missing, never as a client IP", async () => {
		for (const value of ["unknown", "127.1", "1", "0x7f.0.0.1", "198.51.100.1:", "[::1"]) {
			expect(await clientIP(PROXY_V4, { "X-Real-IP": value })).toBe(PROXY_V4);
		}
		const headers = { "X-Real-IP": "unknown", "X-Forwarded-For": "198.51.100.4" };
		expect(await clientIP(PROXY_V4, headers)).toBe("198.51.100.4");
	});

	test("with no socket address, X-Real-IP is used with W1501, if it is an IP", async () => {
		expect(await clientIP(null, { "X-Real-IP": "::ffff:198.51.100.1" })).toBe("198.51.100.1");
		expect(w1501Count()).toBe(1);
		expect(await clientIP(null, { "X-Real-IP": "unknown" })).toBe("unknown");
		expect(await clientIP(null)).toBe("unknown");
		expect(w1501Count()).toBe(1);
	});
});
