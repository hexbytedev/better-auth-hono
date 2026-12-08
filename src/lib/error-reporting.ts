/**
 * Server-side error reporting. Every call site passes a fixed code from
 * `error-codes.ts`: the console line and the Sentry issue both start with it
 * (`E1107`), so a search for the number finds the one place it came from.
 *
 * What goes out, to the console and (when `SENTRY_DSN` is set) to Sentry:
 * - the code and its description;
 * - what failed: for a call to another service (`UpstreamHttpError`,
 *   `EmailSendError`), the service, method, path and HTTP status; for a
 *   database error, the Postgres error class and SQLSTATE; for anything else,
 *   the error type and a scrubbed message, plus the stack frames for Sentry;
 * - the IDs the call site passes (`ErrorIds`). `email` and `ip` are masked
 *   here; every other value must look like an ID or it is redacted.
 *
 * What never goes out: the caught error object itself (a Drizzle error message
 * holds the SQL and its parameters, such as an email address), request or
 * response bodies, query strings, cookies, credentials, tokens.
 */
import * as Sentry from "@sentry/bun";
import { DrizzleQueryError } from "drizzle-orm/errors";
import { ERROR_CODES, type ErrorCode } from "./error-codes";
import { EmailSendError, UpstreamHttpError } from "./errors";
import { maskEmail, maskIpAddress } from "./redaction";
import { safeId, safePath, scrubText } from "./scrub";

/** The values that may go along with a report. */
export type ErrorIds = Partial<
	Record<
		| "userId"
		| "email"
		| "ip"
		| "status"
		| "emailType"
		| "otpType"
		| "count"
		| "limit"
		| "offset"
		| "method"
		| "path"
		| "cooldownSeconds"
		| "lockedIps",
		string | number | boolean | null | undefined
	>
>;

type Described = {
	/** For grouping in Sentry: `http_403`, `DatabaseError_57P01`, `TimeoutError`... */
	kind: string;
	/** One line on what happened, safe to log. */
	summary: string;
	/** Stack frames only (no message line), for Sentry. */
	frames?: string;
};

/** Only the `at ...` lines of a stack: they name code locations, never data. */
function framesOf(stack: string | undefined): string | undefined {
	const frames = stack
		?.split("\n")
		.filter((line) => /^\s+at\s/.test(line))
		.slice(0, 30)
		.join("\n");
	return frames || undefined;
}

/** A short code an error carries (`ECONNREFUSED`, a Postgres SQLSTATE), if it has one. */
function codeOf(error: Error): string | undefined {
	// Only string codes: a DOMException's numeric `code` (23 for TimeoutError) says nothing.
	const code = (error as Error & { code?: string | number }).code;
	return typeof code === "string" && /^[A-Za-z0-9_]{1,32}$/.test(code) ? code : undefined;
}

/** The scrubbed message of an error, or a fixed text for a parse error (it quotes the input). */
function messageOf(error: Error): string {
	if (error.name === "SyntaxError") return "malformed input (JSON or similar)";
	return scrubText(error.message);
}

function describe(error: unknown): Described {
	if (error === undefined || error === null) return { kind: "none", summary: "" };

	if (error instanceof UpstreamHttpError) {
		return {
			kind: `http_${error.status}`,
			summary: `${error.service} ${error.method} ${safePath(error.path)} -> HTTP ${error.status}`,
		};
	}

	if (error instanceof EmailSendError) {
		const status = error.status ? `HTTP ${error.status}` : "no status";
		return {
			kind: `resend_${safeId(error.resendName)}`,
			summary: `resend send ${safeId(error.emailType)} -> ${status} (${safeId(error.resendName)}): ${messageOf(error)}`,
			frames: framesOf(error.stack),
		};
	}

	if (error instanceof DrizzleQueryError) {
		// Its message is "Failed query: <sql> params: <values>": never use it.
		// The Postgres error that caused it says what went wrong.
		const cause = error.cause instanceof Error ? error.cause : undefined;
		const code = cause ? codeOf(cause) : undefined;
		return {
			kind: cause ? `${cause.name}${code ? `_${code}` : ""}` : "DrizzleQueryError",
			summary: cause
				? `database query failed: ${cause.name}${code ? ` [${code}]` : ""}: ${messageOf(cause)}`
				: "database query failed",
			frames: framesOf(error.stack),
		};
	}

	if (error instanceof Error) {
		const code = codeOf(error);
		const status = (error as Error & { status?: number | string }).status;
		const httpStatus = typeof status === "number" ? status : undefined;
		return {
			kind: `${error.name}${code ? `_${code}` : httpStatus ? `_${httpStatus}` : ""}`,
			summary: `${error.name}${code ? ` [${code}]` : ""}${httpStatus ? ` (HTTP ${httpStatus})` : ""}: ${messageOf(error)}`,
			frames: framesOf(error.stack),
		};
	}

	return { kind: "non_error", summary: `a ${typeof error} was thrown` };
}

function cleanIds(ids: ErrorIds | undefined): Record<string, string> {
	const result: Record<string, string> = {};
	for (const [key, value] of Object.entries(ids ?? {})) {
		if (value === undefined || value === null || value === "") continue;
		if (key === "email") result[key] = maskEmail(String(value));
		else if (key === "ip") result[key] = maskIpAddress(String(value));
		else if (key === "path") result[key] = safePath(String(value));
		else result[key] = safeId(value);
	}
	return result;
}

function line(
	prefix: "E" | "W",
	code: ErrorCode,
	described: Described,
	ids: Record<string, string>,
): string {
	const idText = Object.entries(ids)
		.map(([key, value]) => `${key}=${value}`)
		.join(" ");
	return [`[${prefix}${code}] ${ERROR_CODES[code]}`, described.summary, idText]
		.filter(Boolean)
		.join(" | ");
}

/**
 * Logs an error safely and sends it to Sentry. `error` is whatever was caught
 * (or nothing, for a failure the code detected itself); it is never logged or
 * sent as is. Never throws.
 */
export function reportServerError(code: ErrorCode, error?: unknown, ids?: ErrorIds): void {
	try {
		const described = describe(error);
		const safeIds = cleanIds(ids);
		console.error(line("E", code, described, safeIds));

		if (!Sentry.isInitialized()) return;
		// A fresh error: the original may carry queries, bodies or data in its properties.
		const report = new Error(
			described.summary ? `${ERROR_CODES[code]}: ${described.summary}` : ERROR_CODES[code],
		);
		report.name = `E${code}`;
		const frames = described.frames ?? framesOf(report.stack);
		report.stack = `${report.name}: ${report.message}${frames ? `\n${frames}` : ""}`;
		Sentry.withScope((scope) => {
			scope.setTag("errorCode", `E${code}`);
			scope.setTag("errorKind", described.kind);
			scope.setContext("ids", safeIds);
			scope.setFingerprint([`E${code}`, described.kind]);
			Sentry.captureException(report);
		});
	} catch {
		// Reporting must never break the request it reports on.
	}
}

/**
 * Logs something worth noticing that is not a fault of ours (a blocked
 * sign-up, a failed login, a degraded fallback). Console only, same safety
 * rules, never Sentry. Never throws.
 */
export function logServerWarning(code: ErrorCode, error?: unknown, ids?: ErrorIds): void {
	try {
		console.warn(line("W", code, describe(error), cleanIds(ids)));
	} catch {
		// Never break the request.
	}
}
