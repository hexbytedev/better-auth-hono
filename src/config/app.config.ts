// src/config/app.config.ts
// Loads .env first so these module-scope reads see it whatever the import order (dotenv is idempotent).
import "dotenv/config";

// Default application settings
const DEFAULT_APP_PORT = 8558;

import { invalidEnv, requireEnv } from "../lib/env";

const ALLOWED_ORIGINS = requireEnv("ALLOWED_ORIGINS");

/**
 * Safely trim a string value, handling undefined/null
 */
function safeTrim(value: string | undefined | null): string {
	if (value === undefined || value === null) return "";
	return value.trim();
}

/**
 * Parse comma-separated string to array, trimming all whitespace
 */
function parseCommaSeparated(value: string | undefined): string[] {
	const trimmed = safeTrim(value);
	if (!trimmed) return [];

	return trimmed
		.split(",")
		.map((item) => item.trim())
		.filter((item) => item.length > 0);
}

/**
 * Parse and validate a number from environment variable
 * Returns default if not provided, invalid, or out of range
 */
export function parseNumber(
	value: string | undefined,
	defaultValue: number,
	options?: { min?: number; max?: number; name?: string },
): number {
	const trimmed = safeTrim(value);
	if (!trimmed) return defaultValue;

	const parsed = Number.parseInt(trimmed, 10);

	if (Number.isNaN(parsed)) {
		console.warn(`Invalid ${options?.name || "value"}: "${value}". Using default: ${defaultValue}`);
		return defaultValue;
	}

	const min = options?.min ?? Number.MIN_SAFE_INTEGER;
	const max = options?.max ?? Number.MAX_SAFE_INTEGER;

	// Out-of-range: fall back to the default rather than clamp, so a misconfigured
	// value never silently becomes a surprising boundary (e.g. APP_PORT=0 -> 1).
	if (parsed < min || parsed > max) {
		console.warn(
			`${options?.name || "Value"} ${parsed} is outside [${min}, ${max}]. Using default: ${defaultValue}`,
		);
		return defaultValue;
	}

	return parsed;
}

/**
 * Token expiration in seconds. Default: 3600 (1 hour), minimum 60s.
 */
export const TOKEN_EXPIRATION_SECONDS = parseNumber(process.env.TOKEN_EXPIRATION_SECONDS, 3600, {
	min: 60,
	name: "TOKEN_EXPIRATION_SECONDS",
});

/**
 * OTP expiration in seconds. Default: 300 (5 minutes), minimum 30s.
 */
export const OTP_EXPIRATION_SECONDS = parseNumber(process.env.OTP_EXPIRATION_SECONDS, 300, {
	min: 30,
	name: "OTP_EXPIRATION_SECONDS",
});

const DURATION_UNIT_SECONDS = { s: 1, m: 60, h: 3600, d: 86400, w: 604800 } as const;

/**
 * Parse "7D", "12H", "100M" (minutes), "W" or a plain number of seconds.
 * Empty returns undefined (the Better Auth default then applies). Invalid or out-of-range
 * values are reported through invalidEnv() and also return undefined.
 */
export function parseDuration(
	value: string | undefined,
	options: { min: number; max: number; minLabel: string; maxLabel: string; name: string },
): number | undefined {
	const trimmed = safeTrim(value);
	if (!trimmed) return undefined;

	const match = /^(\d+)?\s*([smhdw])?$/i.exec(trimmed);
	if (!match || (!match[1] && !match[2])) {
		invalidEnv(
			`${options.name}="${trimmed}" is not a duration. Use a number of seconds, or a number with S, M, H, D or W.`,
		);
		return undefined;
	}

	const amount = match[1] ? Number.parseInt(match[1], 10) : 1;
	const unit = match[2]
		? DURATION_UNIT_SECONDS[match[2].toLowerCase() as keyof typeof DURATION_UNIT_SECONDS]
		: 1;
	const seconds = amount * unit;

	if (seconds < options.min || seconds > options.max) {
		invalidEnv(
			`${options.name}="${trimmed}" is outside the allowed range of ${options.minLabel} to ${options.maxLabel}.`,
		);
		return undefined;
	}

	return seconds;
}

const SESSION_MIN_SECONDS = 60;
const SESSION_MAX_SECONDS = 365 * 86400;

const SESSION_VARS = ["SESSION_EXPIRES_IN", "SESSION_UPDATE_AGE", "SESSION_FRESH_AGE"] as const;

/**
 * Session timing. Either all three vars are empty (Better Auth defaults apply) or all three
 * are set. A partial set, a malformed value, or an update age longer than the expiry stops
 * the start through checkEnv().
 */
function loadSessionSettings(): {
	expiresIn?: number;
	updateAge?: number;
	freshAge?: number;
} {
	const raws = SESSION_VARS.map((name) => safeTrim(process.env[name]));
	const [expiresRaw, updateRaw, freshRaw] = raws;
	const missing = SESSION_VARS.filter((_, i) => !raws[i]);

	if (missing.length === SESSION_VARS.length) return {};
	if (missing.length > 0) {
		invalidEnv(
			`Set all of ${SESSION_VARS.join(", ")}, or leave all of them empty to use the Better Auth defaults. Missing: ${missing.join(", ")}.`,
		);
		return {};
	}

	const range = {
		min: SESSION_MIN_SECONDS,
		max: SESSION_MAX_SECONDS,
		minLabel: "1M",
		maxLabel: "365D",
	};
	const expiresIn = parseDuration(expiresRaw, { ...range, name: "SESSION_EXPIRES_IN" });
	const updateAge = parseDuration(updateRaw, { ...range, name: "SESSION_UPDATE_AGE" });
	const freshAge = parseDuration(freshRaw, { ...range, name: "SESSION_FRESH_AGE" });

	// Strictly shorter: with equal values an active session is only extended after it has
	// already expired, so the user is logged out at the expiry time even while active.
	if (expiresIn !== undefined && updateAge !== undefined && updateAge >= expiresIn) {
		invalidEnv(
			`SESSION_UPDATE_AGE="${updateRaw}" must be shorter than SESSION_EXPIRES_IN="${expiresRaw}". An active session would otherwise expire before it is extended.`,
		);
	}

	return { expiresIn, updateAge, freshAge };
}

const sessionSettings = loadSessionSettings();

/** Session lifetime in seconds, or undefined to use the Better Auth default. */
export const SESSION_EXPIRES_IN = sessionSettings.expiresIn;
/** Refresh interval in seconds, or undefined to use the Better Auth default. */
export const SESSION_UPDATE_AGE = sessionSettings.updateAge;
/** Freshness window in seconds, or undefined to use the Better Auth default. */
export const SESSION_FRESH_AGE = sessionSettings.freshAge;

/**
 * Get application port from environment variable
 * Default: 8558, Valid range: 1-65535
 */
export function getAppPort(): number {
	return parseNumber(process.env.APP_PORT, DEFAULT_APP_PORT, {
		min: 1,
		max: 65535,
		name: "APP_PORT",
	});
}

/**
 * Get application host from environment variable
 * Returns undefined if not provided (lets the server bind to default)
 */
export function getAppHost(): string | undefined {
	const trimmed = safeTrim(process.env.APP_HOST);
	return trimmed || undefined;
}

/**
 * Normalize a configured origin to the exact form a browser sends in the Origin
 * header (scheme://host[:port], lowercased, no path or trailing slash), so the
 * CORS / trustedOrigins exact-match comparison works. Returns null for anything
 * that is not a usable absolute web origin.
 */
function normalizeOrigin(value: string): string | null {
	try {
		const origin = new URL(value).origin;
		// `new URL(...).origin` is the string "null" for opaque origins (non-web
		// schemes); never allow that, or a request with `Origin: null` would match.
		if (origin === "null") {
			console.warn(`[CORS] Ignoring origin with no usable value: "${value}"`);
			return null;
		}
		return origin;
	} catch {
		console.warn(`[CORS] Ignoring invalid origin entry: "${value}"`);
		return null;
	}
}

/**
 * Get allowed origins from environment variables, normalized to the exact form
 * browsers send (scheme://host[:port]) so the CORS / trustedOrigins comparison
 * works even if ALLOWED_ORIGINS has a trailing slash, path, or mixed case.
 */
export function getAllowedOrigins(): string[] {
	const raw = parseCommaSeparated(ALLOWED_ORIGINS).filter((value) => value.length > 0);

	const normalized = raw.map(normalizeOrigin).filter((origin): origin is string => origin !== null);

	// Remove duplicates
	return [...new Set(normalized)];
}
