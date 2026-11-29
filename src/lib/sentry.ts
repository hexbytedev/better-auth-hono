/**
 * Sentry for the server. Started from `src/instrument.ts`, before any other
 * module loads; without `SENTRY_DSN` it stays off and `reportServerError`
 * only writes the console line.
 *
 * Every error event passes `scrubEvent` first, also the ones Sentry records
 * by itself (uncaught exceptions, unhandled rejections): no user, no headers,
 * cookies, bodies or query strings, and scrubbed error messages. Tracing
 * (only with SENTRY_TRACES_SAMPLE_RATE) streams spans, which `beforeSend`
 * does not see; `dataCollection` keeps headers, bodies and query strings out
 * of them.
 *
 * `@sentry/bun` v11 collects request data by default (`dataCollection`), and
 * the old `sendDefaultPii` switch no longer exists, so everything is turned
 * off here explicitly.
 */

import type { Breadcrumb, ErrorEvent } from "@sentry/bun";
import * as Sentry from "@sentry/bun";
import { safePath, scrubText } from "./scrub";

/** Integrations that would copy console output or local variables into events. */
const DROPPED_INTEGRATIONS = new Set(["Console", "LocalVariables", "LocalVariablesAsync"]);

/** A Drizzle error message holds the SQL and its parameters (emails, names). */
const DRIZZLE_QUERY_MESSAGE = /^Failed query:/;

function scrubBreadcrumb(breadcrumb: Breadcrumb): Breadcrumb | null {
	// Console breadcrumbs repeat whatever any library printed.
	if (breadcrumb.category === "console") return null;
	const data = breadcrumb.data ?? {};
	return {
		...breadcrumb,
		message: breadcrumb.message ? scrubText(breadcrumb.message) : undefined,
		// Outgoing requests: method, path and status only
		data:
			breadcrumb.category === "http" || breadcrumb.category === "fetch"
				? {
						method: data.method,
						url: typeof data.url === "string" ? safePath(data.url) : undefined,
						status_code: data.status_code,
					}
				: undefined,
	};
}

function scrubMessage(value: string): string {
	return DRIZZLE_QUERY_MESSAGE.test(value)
		? "database query failed (query and parameters removed)"
		: scrubText(value);
}

export function scrubEvent(event: ErrorEvent): ErrorEvent {
	delete event.user;
	delete event.extra;
	if (event.request) {
		// Method and path only: headers carry Basic Auth credentials and session
		// cookies, the query and body carry tokens and personal data.
		event.request = {
			method: event.request.method,
			url: event.request.url ? safePath(event.request.url) : undefined,
		};
	}
	if (event.breadcrumbs) {
		event.breadcrumbs = event.breadcrumbs
			.map(scrubBreadcrumb)
			.filter((crumb): crumb is Breadcrumb => crumb !== null);
	}
	if (event.message) event.message = scrubMessage(event.message);
	for (const exception of event.exception?.values ?? []) {
		if (exception.value) exception.value = scrubMessage(exception.value);
		for (const frame of exception.stacktrace?.frames ?? []) delete frame.vars;
	}
	return event;
}

/** Parses SENTRY_TRACES_SAMPLE_RATE: a number in [0, 1], otherwise tracing stays off. */
function tracesSampleRateOf(raw: string | undefined): number | undefined {
	if (!raw) return undefined;
	const rate = Number.parseFloat(raw);
	if (Number.isFinite(rate) && rate >= 0 && rate <= 1) return rate;
	console.warn(
		`[Sentry] Invalid SENTRY_TRACES_SAMPLE_RATE: "${raw}"; expected a number between 0 and 1. Tracing is off.`,
	);
	return undefined;
}

/** Starts Sentry when `SENTRY_DSN` is set. */
export function initSentry(): void {
	const dsn = process.env.SENTRY_DSN?.trim();
	if (!dsn) {
		console.log("[Sentry] Off (SENTRY_DSN not set); errors are only logged");
		return;
	}
	if (process.env.SENTRY_SEND_DEFAULT_PII?.trim().toLowerCase() === "true") {
		console.warn(
			"[Sentry] SENTRY_SEND_DEFAULT_PII is no longer supported and is ignored: no personal data is sent to Sentry.",
		);
	}
	const tracesSampleRate = tracesSampleRateOf(process.env.SENTRY_TRACES_SAMPLE_RATE?.trim());

	Sentry.init({
		dsn,
		environment: process.env.NODE_ENV || undefined,
		// Collect nothing about users or requests (the v11 defaults collect all of it);
		// `scrubEvent` below is the second line of defence.
		dataCollection: {
			userInfo: false,
			cookies: false,
			httpHeaders: false,
			httpBodies: [],
			urlQueryParams: false,
			graphQL: { document: false, variables: false },
			genAI: { inputs: false, outputs: false },
			mcp: { inputs: false, outputs: false },
			databaseQueryData: false,
			queues: false,
			stackFrameVariables: false,
		},
		...(tracesSampleRate !== undefined ? { tracesSampleRate } : {}),
		integrations: (defaults) =>
			defaults.filter((integration) => !DROPPED_INTEGRATIONS.has(integration.name)),
		beforeBreadcrumb: scrubBreadcrumb,
		beforeSend: scrubEvent,
	});

	let host = "configured DSN";
	try {
		host = new URL(dsn).host;
	} catch {
		// An invalid DSN is reported by the SDK itself.
	}
	console.log(
		`[Sentry] On (${host})${tracesSampleRate !== undefined ? `, traces sample rate ${tracesSampleRate}` : ", tracing off"}`,
	);
}
