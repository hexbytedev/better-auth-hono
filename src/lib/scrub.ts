/**
 * Strips secrets and personal data from text and IDs before they reach the
 * server log or Sentry. Used by `error-reporting.ts` and by Sentry's
 * `beforeSend` / `beforeBreadcrumb` (`sentry.ts`).
 */

/** An ID, a code or a file name: letters, digits and `_ . : -`, nothing else. */
const ID_LIKE = /^[A-Za-z0-9_.:-]{1,128}$/;

/** An IPv4 address, or an IPv6 address written with at least four groups or with `::`. */
const IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const IPV6 = /^(?:[0-9a-f]{0,4}:){2,7}[0-9a-f]{0,4}$/i;

export const REDACTED = "[redacted]";

function isIpAddress(text: string): boolean {
	if (IPV4.test(text)) return true;
	return IPV6.test(text) && (text.includes("::") || text.split(":").length >= 4);
}

/** The value if it looks like an ID (and not like an IP address), otherwise `[redacted]`. */
export function safeId(value: string | number | boolean): string {
	const text = String(value);
	return ID_LIKE.test(text) && !isIpAddress(text) ? text : REDACTED;
}

/**
 * A URL or path reduced to its path: no origin, no query, no fragment, and
 * every segment that is not ID-like (or is an IP address) replaced.
 * `https://api.github.com/user/emails?x=1` becomes `/user/emails`, and
 * `/email/a%40b.com` becomes `/email/:redacted`.
 */
export function safePath(url: string | undefined): string {
	if (!url) return "";
	let path = url;
	try {
		if (/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) path = new URL(url).pathname;
	} catch {
		return REDACTED;
	}
	path = path.split(/[?#]/)[0];
	return path
		.split("/")
		.map((segment) => (segment === "" || safeId(segment) !== REDACTED ? segment : ":redacted"))
		.join("/");
}

const PATTERNS: Array<[RegExp, string]> = [
	// Inline files first, before other rules split them up (data URIs)
	[/data:[\w/+.-]+;base64,[A-Za-z0-9+/=]+/g, REDACTED],
	// Credentials in headers or text
	[/\b(Bearer|Basic)\s+[^\s"',;]+/gi, `$1 ${REDACTED}`],
	// JWTs anywhere
	[/eyJ[\w-]+\.[\w-]+\.[\w-]*/g, REDACTED],
	// Connection strings carry a password: postgres://user:pass@host/db
	[/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@"']+@/gi, `$1${REDACTED}@`],
	// Query strings carry tokens and codes: keep the path only
	[/(https?:\/\/[^\s?#"']+)[?#][^\s"']*/gi, `$1?${REDACTED}`],
	// Email addresses, also URL-encoded (a%40b.com, as in the fraud-check URL)
	[/[^\s@"'<>(),;:/]+(?:@|%40)[^\s@"'<>(),;:/]+\.[a-z]{2,}/gi, REDACTED],
	// IPv4: keep the first two octets, like maskIpAddress
	[/\b(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}\b/g, "$1.$2.x.x"],
	// IPv6 with four or more groups, or with "::"
	[/\b(?:[0-9a-f]{1,4}:){3,7}[0-9a-f]{1,4}\b/gi, REDACTED],
	[/(?:[0-9a-f]{1,4}:)*::(?:[0-9a-f]{1,4}:?)*[0-9a-f]{1,4}/gi, REDACTED],
	// Long opaque strings: keys, secrets, tokens. No "/" in the class, so a path
	// of short IDs is not mistaken for one.
	[/[A-Za-z0-9+_-]{40,}={0,2}/g, REDACTED],
];

/** Text with credentials, contact data, IPs and long secrets removed, at most 300 characters. */
export function scrubText(text: string): string {
	let result = text;
	for (const [pattern, replacement] of PATTERNS) result = result.replace(pattern, replacement);
	return result.length > 300 ? `${result.slice(0, 300)}…` : result;
}
