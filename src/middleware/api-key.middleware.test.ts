import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	setSystemTime,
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

// getConnInfo from @hono/bun reads the TCP address from env.requestIP, which
// Bun.serve passes in production. Null stands for no socket information.
function fromSocket(address: string | null) {
	return {
		requestIP: () => (address === null ? null : { address, family: "", port: 40000 }),
	};
}

// The lockout counts wrong logins per IP, so tests that are not about it send
// each request from a new address.
let nextIP = 0;
function freshIP(): string {
	const n = nextIP++;
	return `198.18.${(n >> 8) & 255}.${n & 255}`;
}

function send(headers: Record<string, string> = {}, ip = freshIP()) {
	return app.request("/protected", { headers }, fromSocket(ip));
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
		const res = await send(basic(ENV.API_AUTH_USER, ENV.API_AUTH_PASSWORD));
		expect(res.status).toBe(200);
		expect(w1503Count()).toBe(0);
	});

	test("rejects a wrong password, a wrong user, and a missing header", async () => {
		const wrongPass = await send(basic(ENV.API_AUTH_USER, "nope"));
		const wrongUser = await send(basic("nope", ENV.API_AUTH_PASSWORD));
		const missing = await send();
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
		const statuses = await Promise.all(cases.map(async (headers) => (await send(headers)).status));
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
			await send(basic("attacker", `guess-${i}`));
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

	async function clientIP(socket: string | null, headers: Record<string, string> = {}) {
		return (await ipApp.request("/ip", { headers }, fromSocket(socket))).text();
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

describe("Basic Auth lockout", () => {
	// Runs on the instance from the top of this file: Basic Auth on, no
	// API_ALLOWED_IPS, the default 3 wrong logins and 15M cooldown.
	const right = () => basic(ENV.API_AUTH_USER, ENV.API_AUTH_PASSWORD);
	const wrong = () => basic(ENV.API_AUTH_USER, "nope");

	afterEach(() => {
		setSystemTime();
	});

	function w1505Lines(): string[] {
		return warnSpy.mock.calls.map(([line]) => String(line)).filter((l) => l.startsWith("[W1505]"));
	}

	async function lockOut(ip: string) {
		const statuses: number[] = [];
		for (let i = 0; i < 3; i++) statuses.push((await send(wrong(), ip)).status);
		return statuses;
	}

	test("the third wrong login locks the IP: 429 with Retry-After, even for right credentials", async () => {
		const ip = freshIP();
		expect(await lockOut(ip)).toEqual([401, 401, 401]);

		const blocked = await send(right(), ip);
		expect(blocked.status).toBe(429);
		expect(blocked.headers.get("Retry-After")).toBe("900");
		expect(await blocked.json()).toEqual({
			success: false,
			error: "Too Many Requests",
			message: "Too many failed login attempts. Try again later.",
		});
		expect((await send({}, ip)).status).toBe(429);

		// Another IP is not affected.
		expect((await send(right())).status).toBe(200);
	});

	test("the lockout logs one short W1505 line with the masked IP; blocked requests log nothing", async () => {
		const ip = freshIP();
		await lockOut(ip);
		for (let i = 0; i < 5; i++) await send(wrong(), ip);

		const lines = w1505Lines();
		expect(lines).toHaveLength(1);
		expect(lines[0]).toContain("ip=198.18.x.x");
		expect(lines[0]).toContain("cooldownSeconds=900");
		expect(lines[0]).not.toContain(ip);
		// Wrong logins during the lockout are not checked, so only the first three log W1503.
		expect(w1503Count()).toBe(3);
	});

	test("lockedIps counts the IPs locked at that moment", async () => {
		setSystemTime(new Date("2030-01-01T00:00:00Z"));
		await lockOut(freshIP());
		await lockOut(freshIP());
		const lines = w1505Lines();
		expect(lines[0]).toContain("lockedIps=1");
		expect(lines[1]).toContain("lockedIps=2");
	});

	test("after the cooldown the IP may log in again; the next lockout is twice as long", async () => {
		const start = new Date("2031-01-01T00:00:00Z").getTime();
		setSystemTime(new Date(start));
		const ip = freshIP();
		await lockOut(ip);

		setSystemTime(new Date(start + 899_000));
		expect((await send(right(), ip)).status).toBe(429);
		setSystemTime(new Date(start + 900_000));
		expect(await lockOut(ip)).toEqual([401, 401, 401]);
		expect((await send(right(), ip)).headers.get("Retry-After")).toBe("1800");

		setSystemTime(new Date(start + 2_700_000));
		expect((await send(right(), ip)).status).toBe(200);
	});

	test("a right login clears earlier wrong ones; a missing header does not count", async () => {
		const ip = freshIP();
		await send(wrong(), ip);
		await send(wrong(), ip);
		expect((await send(right(), ip)).status).toBe(200);
		await send(wrong(), ip);
		await send(wrong(), ip);
		for (let i = 0; i < 5; i++) expect((await send({}, ip)).status).toBe(401);
		expect((await send(right(), ip)).status).toBe(200);
	});

	test("IPv6 addresses in one /64 share a lockout", async () => {
		await send(wrong(), "2001:db8:aa:1::1");
		await send(wrong(), "2001:db8:aa:1::2");
		await send(wrong(), "2001:db8:aa:1:ffff:ffff:ffff:ffff");
		expect((await send(right(), "2001:db8:aa:1::99")).status).toBe(429);
		expect((await send(right(), "2001:db8:aa:2::1")).status).toBe(200);
		expect(w1505Lines()[0]).toContain("ip=2001:db8:****");
	});
});

describe("Basic Auth lockout with API_ALLOWED_IPS", () => {
	const ALLOWED = "198.51.100.10";
	let allowApp: Hono;

	beforeAll(async () => {
		process.env.API_ALLOWED_IPS = ALLOWED;
		const specifier = "./api-key.middleware.ts?allowlist-test";
		const mod: typeof import("./api-key.middleware") = await import(specifier);
		delete process.env.API_ALLOWED_IPS;
		expect(mod.isLockoutEnabled).toBe(false);
		allowApp = new Hono();
		allowApp.get("/protected", mod.validateBasicAuth, (c) => c.json({ ok: true }));
	});

	test("is off: the allowed IP is never locked, other IPs get 403", async () => {
		const request = (headers: Record<string, string>, ip: string) =>
			allowApp.request("/protected", { headers }, fromSocket(ip));
		for (let i = 0; i < 5; i++) {
			expect((await request(basic(ENV.API_AUTH_USER, "nope"), ALLOWED)).status).toBe(401);
		}
		expect((await request(basic(ENV.API_AUTH_USER, ENV.API_AUTH_PASSWORD), ALLOWED)).status).toBe(
			200,
		);
		expect((await request(basic(ENV.API_AUTH_USER, "nope"), "203.0.113.1")).status).toBe(403);
	});
});
