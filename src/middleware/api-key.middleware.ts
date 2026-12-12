import { timingSafeEqual } from "node:crypto";
import { getConnInfo } from "@hono/bun";
import type { Context, Next } from "hono";
import * as ipaddr from "ipaddr.js";
import { BASIC_AUTH_COOLDOWN, BASIC_AUTH_MAX_FAILURES } from "../config/app.config";
import { logServerWarning, reportServerError } from "../lib/error-reporting";
import { BasicAuthLockout, lockoutKey } from "./basic-auth-lockout";

// ── Environment Variables ──────────────────────────────────────────

// Get credentials from env and trim whitespace safely
const AUTH_USER = process.env.API_AUTH_USER?.trim();
const AUTH_PASS = process.env.API_AUTH_PASSWORD?.trim();

// Get allowed IPs from env (comma-separated, trim each)
const ALLOWED_IPS_RAW = process.env.API_ALLOWED_IPS?.trim();
const ALLOWED_IPS = ALLOWED_IPS_RAW
	? ALLOWED_IPS_RAW.split(",")
			.map((ip) => ip.trim())
			.filter((ip) => ip.length > 0)
	: [];

// Load trusted proxies (e.g., nginx IPs/CIDRs)
const TRUSTED_PROXIES_RAW = process.env.TRUSTED_PROXIES?.trim() || "";
const TRUSTED_PROXIES = TRUSTED_PROXIES_RAW
	? TRUSTED_PROXIES_RAW.split(",")
			.map((p) => p.trim())
			.filter((p) => p.length > 0)
	: [];

// Check if Basic Auth is enabled
export const isBasicAuthEnabled = !!(AUTH_USER && AUTH_PASS);

// Check if IP whitelist is enabled (requires Basic Auth to be enabled)
export const isIPWhitelistEnabled = isBasicAuthEnabled && ALLOWED_IPS.length > 0;

// Lock out IPs after repeated wrong logins. Not needed with the whitelist: only
// listed IPs reach the credential check at all.
export const isLockoutEnabled = isBasicAuthEnabled && !isIPWhitelistEnabled;
const lockout = isLockoutEnabled
	? new BasicAuthLockout(BASIC_AUTH_MAX_FAILURES, BASIC_AUTH_COOLDOWN)
	: null;

// Internal header used to carry the server-resolved client IP into the
// Better-Auth handler. The app sets it (overwriting any client-supplied value)
// on every /api/auth/* request, so auth hooks read a validated IP rather than
// spoofable forwarded headers.
export const VERIFIED_CLIENT_IP_HEADER = "x-verified-client-ip";

// ── IP & CIDR Utilities ────────────────────────────────────────────

type IPAddress = ipaddr.IPv4 | ipaddr.IPv6;

/**
 * Parse an IP string into an ipaddr.js address, normalizing IPv4-mapped IPv6
 * (e.g. ::ffff:127.0.0.1) down to its IPv4 form so it compares equal to a bare
 * IPv4 entry. Returns null on any invalid input.
 */
function parseIP(value: string): IPAddress | null {
	const trimmed = value.trim();
	if (!ipaddr.isValid(trimmed)) return null;

	const addr = ipaddr.parse(trimmed);
	if (addr instanceof ipaddr.IPv6 && addr.isIPv4MappedAddress()) {
		return addr.toIPv4Address();
	}
	return addr;
}

/**
 * Return a client IP in one canonical form, or null when the value is not an IP.
 *
 * Better Auth's rate limiter puts every request whose IP it cannot parse into one
 * shared counter per path, so a value that is not a plain IP must never be passed
 * on. IPv4-mapped IPv6 becomes plain IPv4 in both its dotted (::ffff:1.2.3.4)
 * and hex (::ffff:102:304) forms. A port, as in "1.2.3.4:5678" or
 * "[2001:db8::1]:5678", is dropped. IPv4 must be four decimal parts: ipaddr.js
 * would also read "1" or "127.1" as an address.
 */
function normalizeIP(value: string): string | null {
	let candidate = value.trim();
	const bracketed = /^\[([^\]]+)\](?::\d+)?$/.exec(candidate);
	if (bracketed) {
		candidate = bracketed[1];
	} else if (/^\d{1,3}(?:\.\d{1,3}){3}:\d+$/.test(candidate)) {
		candidate = candidate.slice(0, candidate.lastIndexOf(":"));
	}

	if (!ipaddr.IPv4.isValidFourPartDecimal(candidate) && !ipaddr.IPv6.isValid(candidate)) {
		return null;
	}
	return parseIP(candidate)?.toString() ?? null;
}

/**
 * True if `clientIP` matches a whitelist/proxy `entry`, which may be a bare IP
 * (exact match) or a CIDR range. IPv4 and IPv6 never cross-match, and any
 * malformed input returns false.
 */
function ipMatchesEntry(clientIP: string, entry: string): boolean {
	const addr = parseIP(clientIP);
	if (!addr) return false;

	try {
		if (entry.includes("/")) {
			const [rangeAddr, bits] = ipaddr.parseCIDR(entry.trim());
			if (addr.kind() !== rangeAddr.kind()) return false;
			return addr.match(rangeAddr, bits);
		}

		const entryAddr = parseIP(entry);
		if (!entryAddr) return false;
		if (addr.kind() !== entryAddr.kind()) return false;
		return addr.toNormalizedString() === entryAddr.toNormalizedString();
	} catch {
		// Malformed CIDR / kind mismatch inside ipaddr.js, fail closed.
		return false;
	}
}

/**
 * Check if an IP is in the trusted proxy list (exact IP or CIDR range).
 */
function isTrustedProxy(ip: string): boolean {
	if (TRUSTED_PROXIES.length === 0) return false;
	return TRUSTED_PROXIES.some((entry) => ipMatchesEntry(ip, entry));
}

/**
 * Check whether a client IP satisfies the configured whitelist
 * (exact IP or CIDR range).
 */
function isIPAllowed(clientIP: string): boolean {
	return ALLOWED_IPS.some((entry) => ipMatchesEntry(clientIP, entry));
}

/**
 * A configured allowlist/proxy entry must be a valid IP or CIDR range.
 */
function isValidEntry(entry: string): boolean {
	return entry.includes("/") ? ipaddr.isValidCIDR(entry) : ipaddr.isValid(entry);
}

/**
 * Fail fast at startup on malformed config so a typo can never silently widen
 * access. Without this, an invalid entry (e.g. "10.0.0.0/" or an IPv6 range
 * where IPv4 was assumed) would be carried into the matcher and fail closed on
 * every request.
 */
function assertValidEntries(entries: string[], source: string): void {
	const invalid = entries.filter((entry) => !isValidEntry(entry));
	if (invalid.length > 0) {
		throw new Error(
			`[Security] ${source} contains invalid IP/CIDR entries: ${invalid.join(", ")}. ` +
				"Each entry must be a valid IPv4/IPv6 address or CIDR range (e.g. 203.0.113.5 or 10.0.0.0/24).",
		);
	}
}

assertValidEntries(ALLOWED_IPS, "API_ALLOWED_IPS");
assertValidEntries(TRUSTED_PROXIES, "TRUSTED_PROXIES");

/**
 * Get the real client IP address.
 *
 * SECURITY MODEL:
 * 1. Use getConnInfo() to get the TCP-level remote address. This
 *    CANNOT be spoofed via HTTP headers.
 * 2. If the TCP connection comes from a trusted proxy (a TRUSTED_PROXIES
 *    entry, e.g. nginx), read X-Real-IP, the authoritative single-IP
 *    header the proxy sets from its own $remote_addr.
 * 3. If the TCP connection is NOT from a trusted proxy (direct access,
 *    bypassing the proxy), use the raw TCP remote address instead and
 *    ignore all forwarded headers.
 *
 * The proxy is the trust boundary: forwarded headers are trusted only when
 * they arrive from a TRUSTED_PROXIES peer. When deploying behind Cloudflare,
 * terminate that trust at nginx: have nginx restore the real visitor IP for
 * Cloudflare's edge ranges and pass it on as X-Real-IP, then set
 * TRUSTED_PROXIES to nginx. See "Running behind nginx / Cloudflare" in the
 * README for a ready-to-use config.
 *
 * Every value runs through normalizeIP(), so the same host is represented
 * identically whichever branch produced it, and a value that is not an IP is
 * treated as missing.
 */
export function getClientIP(c: Context): string {
	// 1. Get the actual TCP-level connection source (unspoofable)
	let socketIP: string | null = null;
	try {
		socketIP = normalizeIP(getConnInfo(c).remote.address ?? "");
	} catch {
		// getConnInfo may fail in some edge cases (e.g., unix sockets)
	}

	// 2. If the direct TCP connection is from a trusted proxy,
	//    trust the X-Real-IP header the proxy set from its $remote_addr.
	if (socketIP && isTrustedProxy(socketIP)) {
		const realIP = normalizeIP(c.req.header("x-real-ip") ?? "");
		if (realIP) {
			return realIP;
		}

		// Fallback: X-Forwarded-For; only safe here because the proxy
		// overwrites it with $remote_addr (not $proxy_add_x_forwarded_for).
		const forwardedFor = normalizeIP(c.req.header("x-forwarded-for")?.split(",")[0] ?? "");
		if (forwardedFor) {
			return forwardedFor;
		}
	}

	// 3. Not a trusted proxy (direct connection bypassing the proxy), or the
	//    proxy sent no usable header. Use the TCP address.
	//    Do NOT read any forwarded headers in this path.
	if (socketIP) {
		return socketIP;
	}

	// 4. Last resort: X-Real-IP only if we couldn't get socket info.
	//    This is a degraded state; log a warning.
	const realIP = normalizeIP(c.req.header("x-real-ip") ?? "");
	if (realIP) {
		logServerWarning(1501);
		return realIP;
	}

	return "unknown";
}

// ── Auth Validation ────────────────────────────────────────────────

/**
 * Constant-time comparison of a submitted credential against the configured one.
 *
 * The submitted value is copied into a buffer the size of the expected value
 * (truncated or zero-padded), so timingSafeEqual always runs over the expected
 * length and never returns early on a mismatch. The length check is separate and
 * always evaluated, so a value that only matches as a prefix is still rejected.
 *
 * Deliberately no hash. A slow KDF (scrypt, bcrypt) runs on the event loop for
 * every request before authentication, which let anyone stall the whole server
 * by sending wrong credentials; it also protects nothing here, because the
 * expected value is a server-side secret, not a hash at rest. A fast hash
 * (HMAC-SHA256) is safe but trips CodeQL's js/insufficient-password-hash rule.
 */
function safeCompare(given: string, expected: string): boolean {
	const expectedBuf = Buffer.from(expected, "utf8");
	const givenBuf = Buffer.from(given, "utf8");

	const padded = Buffer.alloc(expectedBuf.length);
	givenBuf.copy(padded);

	const sameBytes = timingSafeEqual(padded, expectedBuf);
	const sameLength = givenBuf.length === expectedBuf.length;
	return sameBytes && sameLength;
}

/**
 * Validates HTTP Basic Auth (Username & Password)
 * If credentials are not configured, this middleware will be skipped
 */
export const validateBasicAuth = async (c: Context, next: Next) => {
	// If Basic Auth is not configured, skip validation
	if (!isBasicAuthEnabled) {
		await next();
		return;
	}

	// 1. Enforce the IP whitelist BEFORE touching credentials
	if (isIPWhitelistEnabled) {
		const clientIP = getClientIP(c);
		if (!isIPAllowed(clientIP)) {
			logServerWarning(1502, undefined, { ip: clientIP });
			return c.json(
				{
					success: false,
					error: "Forbidden",
					message: "Your IP address is not allowed to access this resource.",
				},
				403,
			);
		}
	}

	// 2. A locked-out client gets 429 without its credentials being checked, so it
	//    cannot keep guessing during the cooldown.
	const clientKey = lockout ? lockoutKey(getClientIP(c)) : "";
	if (lockout) {
		const retryAfter = lockout.retryAfterSeconds(clientKey, Date.now());
		if (retryAfter > 0) {
			c.header("Retry-After", String(retryAfter));
			return c.json(
				{
					success: false,
					error: "Too Many Requests",
					message: "Too many failed login attempts. Try again later.",
				},
				429,
			);
		}
	}

	// 3. Extract Authorization Header
	const authHeader = c.req.header("Authorization");

	if (!authHeader) {
		// Return 401 with WWW-Authenticate header (Standard Basic Auth behavior)
		c.header("WWW-Authenticate", 'Basic realm="API Access"');
		return c.json(
			{
				success: false,
				error: "Unauthorized",
				message: "Authentication required.",
			},
			401,
		);
	}

	// 4. Decode Header (Format: "Basic <base64>")
	const [scheme, token] = authHeader.split(" ");

	if (!scheme || !token || scheme.toLowerCase() !== "basic") {
		c.header("WWW-Authenticate", 'Basic realm="API Access"');
		return c.json(
			{
				success: false,
				error: "Unauthorized",
				message: "Authentication required.",
			},
			401,
		);
	}

	// 5. Decode Base64 and Validate credentials
	try {
		// Decode Base64 string "username:password"
		const credentials = Buffer.from(token, "base64").toString("utf-8");
		const separatorIndex = credentials.indexOf(":");

		if (separatorIndex === -1) {
			return c.json(
				{
					success: false,
					error: "Bad Request",
					message: "Invalid authentication token format.",
				},
				400,
			);
		}

		const username = credentials.slice(0, separatorIndex);
		const password = credentials.slice(separatorIndex + 1);

		// Evaluate both comparisons unconditionally (no `||` short-circuit) so a
		// valid username cannot be told apart from an invalid one by timing.
		const usernameOk = safeCompare(username, AUTH_USER!);
		const passwordOk = safeCompare(password, AUTH_PASS!);
		if (!(usernameOk && passwordOk)) {
			logServerWarning(1503, undefined, { ip: getClientIP(c) });
			if (lockout) {
				const now = Date.now();
				const cooldownSeconds = lockout.recordFailure(clientKey, now);
				if (cooldownSeconds > 0) {
					logServerWarning(1505, undefined, {
						ip: clientKey,
						cooldownSeconds,
						lockedIps: lockout.lockedCount(now),
					});
				}
			}

			c.header("WWW-Authenticate", 'Basic realm="API Access"');
			return c.json(
				{
					success: false,
					error: "Unauthorized",
					message: "Invalid authentication credentials.",
				},
				401,
			);
		}

		// 6. Success
		lockout?.recordSuccess(clientKey);
		await next();
	} catch (error) {
		reportServerError(1504, error);
		return c.json(
			{
				success: false,
				error: "Bad Request",
				message: "Invalid authentication token format.",
			},
			400,
		);
	}
};
