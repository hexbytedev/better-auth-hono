// auth.ts

import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import { expo } from "@better-auth/expo";
import { getAuthenticatorName, passkey } from "@better-auth/passkey";
import { betterAuth } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { emailOTP, jwt, openAPI, twoFactor } from "better-auth/plugins";
import { and, eq, ilike, inArray, not, or, sql } from "drizzle-orm";
import {
	getAllowedOrigins,
	OTP_EXPIRATION_SECONDS,
	RATE_LIMIT_ENABLED,
	RATE_LIMIT_MAX,
	RATE_LIMIT_WINDOW,
	SESSION_EXPIRES_IN,
	SESSION_FRESH_AGE,
	SESSION_UPDATE_AGE,
	TOKEN_EXPIRATION_SECONDS,
} from "./config/app.config";
import { db } from "./db";
import * as schema from "./db/schema";
import {
	sendAccountDeletionEmail,
	sendChangeEmailConfirmationEmail,
	sendChangeEmailVerificationEmail,
	sendOtpEmail,
	sendPasswordResetEmail,
	sendVerificationEmail,
} from "./lib/email";
import { isChangeEmailVerificationToken } from "./lib/email-verification-token";
import { envWithDefault, invalidEnv, requireEnv } from "./lib/env";
import { logServerWarning, reportServerError } from "./lib/error-reporting";
import { UpstreamHttpError } from "./lib/errors";
import { maskEmail, maskIpAddress } from "./lib/redaction";
import { VERIFIED_CLIENT_IP_HEADER } from "./middleware/api-key.middleware";
import {
	deleteUserVerifications,
	listUserEmailAddresses,
} from "./services/account-deletion.service";

const OUTBOUND_REQUEST_TIMEOUT_MS = 5000;

function getRequestSignal(): AbortSignal {
	return AbortSignal.timeout(OUTBOUND_REQUEST_TIMEOUT_MS);
}

const allowedOrigins = getAllowedOrigins();
// An unset ALLOWED_ORIGINS is already reported as missing by requireEnv (app.config.ts).
// Only flag a value that is set but has no usable origin, so checkEnv() can list everything at once.
if (allowedOrigins.length === 0 && process.env.ALLOWED_ORIGINS?.trim()) {
	invalidEnv(
		"ALLOWED_ORIGINS has no valid origin. Use exact origins such as https://app.example.com.",
	);
}

const SERVER_URL = requireEnv("BETTER_AUTH_SERVER_URL");
const BETTER_AUTH_SECRET = requireEnv("BETTER_AUTH_SECRET");
const BETTER_AUTH_RP_ID = requireEnv("BETTER_AUTH_RP_ID");
const BETTER_AUTH_RP_NAME = requireEnv("BETTER_AUTH_RP_NAME");
const JWT_EXPIRATION_TIME = envWithDefault("JWT_EXPIRATION_TIME", "1h");
const TOTP_ISSUER_NAME = envWithDefault("TOTP_ISSUER_NAME", "hexbyte");

// Optional: Fraud check API URL
const FRAUD_CHECK_API_URL = process.env.FRAUD_CHECK_API_URL?.trim();

// Optional: block sign-ups from public/free email providers (gmail.com, etc.)
// using the fraud API's `public_domain` verdict. Requires FRAUD_CHECK_API_URL;
// OAuth sign-ups are unaffected (this hook does not run for social providers).
const BLOCK_PUBLIC_DOMAIN_SIGNUP =
	process.env.BLOCK_PUBLIC_DOMAIN_SIGNUP?.trim().toLowerCase() === "true";

// Cross-subdomain and cookie configuration. Boolean-valued vars are lowercased at
// read so `=== "true"` comparisons accept TRUE/True/etc. (COOKIE_SAME_SITE is an
// enum, normalized separately below; the DOMAIN is a plain string).
const CROSS_SUBDOMAIN_COOKIES_ENABLED =
	process.env.CROSS_SUBDOMAIN_COOKIES_ENABLED?.trim().toLowerCase();
const CROSS_SUBDOMAIN_COOKIES_DOMAIN = process.env.CROSS_SUBDOMAIN_COOKIES_DOMAIN?.trim();
const COOKIE_SAME_SITE = process.env.COOKIE_SAME_SITE?.trim();
const COOKIE_SECURE = process.env.COOKIE_SECURE?.trim().toLowerCase();
const COOKIE_HTTP_ONLY = process.env.COOKIE_HTTP_ONLY?.trim().toLowerCase();
const COOKIE_PARTITIONED = process.env.COOKIE_PARTITIONED?.trim().toLowerCase();

// Normalize SameSite to a valid lowercase value; anything else is left unset so
// Better-Auth's own default applies instead of an invalid cast.
const COOKIE_SAME_SITE_RAW = COOKIE_SAME_SITE?.toLowerCase();
const COOKIE_SAME_SITE_NORMALIZED =
	COOKIE_SAME_SITE_RAW === "strict" ||
	COOKIE_SAME_SITE_RAW === "lax" ||
	COOKIE_SAME_SITE_RAW === "none"
		? COOKIE_SAME_SITE_RAW
		: undefined;

// Browsers reject SameSite=None cookies that are not also Secure.
if (COOKIE_SAME_SITE_NORMALIZED === "none" && COOKIE_SECURE && COOKIE_SECURE !== "true") {
	console.warn(
		"[Cookies] COOKIE_SAME_SITE=none requires COOKIE_SECURE=true; browsers reject SameSite=None cookies without the Secure attribute.",
	);
}

// --- Dynamic Provider Flags ---
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID?.trim();
const GOOGLE_CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET?.trim();
const isGoogleEnabled = Boolean(GOOGLE_CLIENT_ID && GOOGLE_CLIENT_SECRET);

const GITHUB_CLIENT_ID = process.env.GITHUB_CLIENT_ID?.trim();
const GITHUB_CLIENT_SECRET = process.env.GITHUB_CLIENT_SECRET?.trim();
const isGithubEnabled = Boolean(GITHUB_CLIENT_ID && GITHUB_CLIENT_SECRET);

// Allow account linking with different email addresses (e.g., GitHub email differs from signup email).
// Defaults to false (Better Auth's default: requires matching emails for security).
const ACCOUNT_LINKING_ALLOW_DIFFERENT_EMAILS =
	process.env.ACCOUNT_LINKING_ALLOW_DIFFERENT_EMAILS?.trim().toLowerCase() === "true";

// Expo app scheme for deep-link trusted origins
const APP_SCHEME = process.env.APP_SCHEME?.trim();

// Check if email/password authentication should be enabled (Defaults to true unless explicitly "false")
const EMAIL_PASSWORD_ENABLED = process.env.EMAIL_PASSWORD_ENABLED?.trim().toLowerCase() !== "false";

// Email OTP feature flag (Defaults to false unless explicitly "true"). When on, new accounts
// verify their email with a code instead of a link (see emailVerification.sendVerificationEmail).
const EMAIL_OTP_ENABLED = process.env.EMAIL_OTP_ENABLED?.trim().toLowerCase() === "true";

// Account deletion feature flag (Defaults to false unless explicitly "true").
const ACCOUNT_DELETION_ENABLED =
	process.env.ENABLE_ACCOUNT_DELETION?.trim().toLowerCase() === "true";

export const auth = betterAuth({
	baseURL: SERVER_URL,
	trustedOrigins: [
		...allowedOrigins,
		// Expo app scheme for deep link authentication
		...(APP_SCHEME ? [`${APP_SCHEME}://`] : []),
		// Development mode - Expo's exp:// scheme with local IP ranges
		...(process.env.NODE_ENV === "development"
			? ["exp://", "exp://**", "exp://192.168.*.*:*/**"]
			: []),
	],
	secret: BETTER_AUTH_SECRET,

	// Rate limiting: enabled by default in production, disabled in development
	rateLimit: {
		enabled: RATE_LIMIT_ENABLED,
		window: RATE_LIMIT_WINDOW,
		max: RATE_LIMIT_MAX,
		storage: "database",
		// Each request sends an email, so a stolen session could flood the inbox and burn the
		// Resend quota under the general limit. Also caps password guesses through this route.
		customRules: {
			"/delete-user": { window: 600, max: 3 },
		},
	},

	// Conditionally add Social Providers
	socialProviders: {
		...(isGoogleEnabled && {
			google: {
				clientId: GOOGLE_CLIENT_ID as string,
				clientSecret: GOOGLE_CLIENT_SECRET as string,
				redirectURI: `${SERVER_URL}/api/auth/callback/google`,
			},
		}),
		...(isGithubEnabled && {
			github: {
				clientId: GITHUB_CLIENT_ID as string,
				clientSecret: GITHUB_CLIENT_SECRET as string,
				scope: ["read:user", "user:email"],
				redirectURI: `${SERVER_URL}/api/auth/callback/github`,
			},
		}),
	},

	hooks: {
		before: createAuthMiddleware(async (ctx) => {
			// Fraud screening guards the self-serve account-creation paths:
			//   1. Email/password signup (/sign-up/email)
			//   2. Email OTP sign-in (/sign-in/email-otp) - creates account if user doesn't exist
			// Social signup (Google/GitHub) is intentionally NOT screened: the OAuth
			// provider handles fraud on its side.
			const isSignUp =
				(ctx.path === "/sign-up/email" || ctx.path === "/sign-in/email-otp") &&
				ctx.method === "POST";

			if (isSignUp) {
				const body = ctx.body;
				const email = body?.email;

				if (email && typeof email === "string" && FRAUD_CHECK_API_URL) {
					try {
						// Step 1: Check the full email first
						const emailResponse = await fetch(
							`${FRAUD_CHECK_API_URL}/email/${encodeURIComponent(email)}`,
							{
								method: "GET",
								signal: getRequestSignal(),
								redirect: "error",
								headers: {
									"User-Agent": "better-auth-app",
								},
							},
						);

						// Fraud check is enabled (FRAUD_CHECK_API_URL is set), so the remote must
						// explicitly allow this email (HTTP 200). Any other status blocks the
						// signup (fail-closed): we do not let a signup through unless the fraud
						// API confirms the email is allowed.
						if (emailResponse.status !== 200) {
							logServerWarning(1101, undefined, { email, status: emailResponse.status });
							throw new APIError("BAD_REQUEST", {
								code: "EMAIL_NOT_ALLOWED",
								message: "The email address is not allowed. Please use a different email address.",
							});
						}

						// Optional policy: reject public/free email providers (e.g. gmail.com).
						// The email is already allowed (HTTP 200); this is an extra business rule
						// driven by the fraud API's `public_domain` verdict. Only read the body
						// when the flag is on so default behavior is byte-for-byte unchanged. A
						// malformed body throws and is caught below (fail-closed).
						if (BLOCK_PUBLIC_DOMAIN_SIGNUP) {
							const emailData = (await emailResponse.json()) as { public_domain?: boolean };
							if (emailData?.public_domain === true) {
								logServerWarning(1102, undefined, { email });
								throw new APIError("BAD_REQUEST", {
									code: "PUBLIC_DOMAIN_NOT_ALLOWED",
									message:
										"Registrations from public email providers are not allowed. Please use your organization email address.",
								});
							}
						}

						// Step 2: Check IP address.
						// The client IP is resolved once at the Hono layer (getClientIP, which
						// applies the trusted-proxy model) and injected as a server-set header,
						// overwriting any client value. We read only that header here so the
						// fraud check cannot be steered by spoofed forwarded headers.
						const clientIP =
							ctx.request?.headers?.get(VERIFIED_CLIENT_IP_HEADER)?.trim() || "unknown";

						console.log(`Checking IP: ${maskIpAddress(clientIP)} for email: ${maskEmail(email)}`);

						if (clientIP && clientIP !== "unknown") {
							try {
								const ipResponse = await fetch(
									`${FRAUD_CHECK_API_URL}/ip/${encodeURIComponent(clientIP)}`,
									{
										method: "GET",
										signal: getRequestSignal(),
										redirect: "error",
										headers: {
											"User-Agent": "better-auth-app",
										},
									},
								);

								if (ipResponse.status === 200) {
									const ipData = (await ipResponse.json()) as {
										security?: { is_threat?: boolean };
									};
									const security = ipData?.security;

									if (security && security.is_threat === true) {
										logServerWarning(1103, undefined, { ip: clientIP, email });
										throw new APIError("FORBIDDEN", {
											code: "IP_NOT_ALLOWED",
											message: "Registration from your IP is blocked due to security concerns.",
										});
									}
								} else {
									// IP check API returned non-200, log but don't block
									logServerWarning(1104, undefined, { ip: clientIP, status: ipResponse.status });
								}
							} catch (ipError) {
								if (ipError instanceof APIError) {
									throw ipError; // Re-throw security validation errors
								}
								// Log IP check errors but don't block signup
								reportServerError(1105, ipError, { ip: clientIP, email });
							}
						} else {
							logServerWarning(1106, undefined, { email });
						}

						// All checks passed, allow registration
						return;
					} catch (error) {
						if (error instanceof APIError) {
							throw error; // Re-throw fraud verdicts
						}

						// Fraud check is enabled but the remote could not be reached (network
						// error / timeout), so the email was never confirmed as allowed. Fail
						// closed: block the signup instead of letting it through unverified.
						reportServerError(1107, error, { email });

						throw new APIError("SERVICE_UNAVAILABLE", {
							code: "FRAUD_CHECK_UNAVAILABLE",
							message: "We could not verify your registration right now. Please try again later.",
						});
					}
				}
			}
		}),
		after: createAuthMiddleware(async (ctx) => {
			// Only reconcile GitHub emails on the GitHub OAuth callback (sign-in or
			// account link). Better-Auth's OAuth callback resolves to /callback/github
			// and ctx.path is the resolved request path, so without this gate the hook
			// would query the DB and call the GitHub API on every session creation
			// (password login, Google, OTP, passkey).
			if (ctx.path !== "/callback/github") return;

			const newSession = (
				ctx as {
					context?: {
						newSession?: { user?: { id?: string }; userId?: string };
					};
				}
			).context?.newSession;
			const userId: string | undefined = newSession?.user?.id ?? newSession?.userId;
			if (!userId) return;

			try {
				// GitHub email fetching logic...
				const [ghAccount] = await db
					.select({ accessToken: schema.accounts.accessToken })
					.from(schema.accounts)
					.where(and(eq(schema.accounts.userId, userId), eq(schema.accounts.providerId, "github")))
					.limit(1);

				const accessToken = ghAccount?.accessToken;
				if (!accessToken) return;

				const res = await fetch("https://api.github.com/user/emails", {
					headers: {
						Authorization: `Bearer ${accessToken}`,
						Accept: "application/vnd.github+json",
						"X-GitHub-Api-Version": "2022-11-28",
						"User-Agent": "better-auth-app",
					},
					cache: "no-store",
					signal: getRequestSignal(),
					redirect: "error",
				});

				if (!res.ok) {
					reportServerError(
						1201,
						new UpstreamHttpError("github", "GET", "/user/emails", res.status),
						{
							userId,
						},
					);
					return;
				}

				const emails = (await res.json()) as Array<{
					email: string;
					primary?: boolean;
					verified?: boolean;
					visibility?: string | null;
				}>;

				// Process and store verified emails
				const filteredInput = emails
					.filter(
						(e) => Boolean(e.verified) && !/@(?:users\.)?noreply\.github\.com$/i.test(e.email),
					)
					.sort((a, b) => Number(Boolean(b.primary)) - Number(Boolean(a.primary)));

				const seen = new Set<string>();
				const filtered = [] as Array<{
					email: string;
					primary: boolean;
					verified: true;
				}>;
				for (const e of filteredInput) {
					// Normalize casing so user_emails stays consistent with the lowercased
					// users.email Better-Auth writes, and case-variant GitHub addresses
					// (e.g. John@x.com vs john@x.com) collapse to a single row instead of
					// slipping past the case-sensitive (user_id, email) unique.
					const email = e.email.toLowerCase();
					if (seen.has(email)) continue;
					seen.add(email);
					filtered.push({
						email,
						primary: Boolean(e.primary),
						verified: true,
					});
				}

				// Reconcile in one transaction: upsert the current verified set, then
				// prune everything else for this user. Runs even when `filtered` is empty
				// so emails removed or unverified on GitHub get cleaned up.
				const keepEmails = filtered.map((e) => e.email);
				try {
					await db.transaction(async (tx) => {
						if (filtered.length) {
							await tx
								.insert(schema.userEmails)
								.values(
									filtered.map((e) => ({
										userId,
										email: e.email,
										primary: e.primary,
										verified: true,
									})),
								)
								.onConflictDoUpdate({
									target: [schema.userEmails.userId, schema.userEmails.email],
									set: {
										primary: sql`excluded."primary"`,
										verified: true,
									},
								});
						}

						// With a non-empty keep set, prune unverified, noreply, and
						// no-longer-present rows. With an empty keep set (GitHub returned
						// none), prune all of the user's rows.
						const staleCondition =
							keepEmails.length > 0
								? or(
										eq(schema.userEmails.verified, false),
										ilike(schema.userEmails.email, "%@noreply.github.com"),
										ilike(schema.userEmails.email, "%@users.noreply.github.com"),
										not(inArray(schema.userEmails.email, keepEmails)),
									)
								: undefined;

						await tx
							.delete(schema.userEmails)
							.where(
								staleCondition
									? and(eq(schema.userEmails.userId, userId), staleCondition)
									: eq(schema.userEmails.userId, userId),
							);
					});
				} catch (err) {
					reportServerError(1202, err, { userId, count: filtered.length });
				}
			} catch (e) {
				reportServerError(1203, e, { userId });
			}
		}),
	},

	// Conditionally enable Email & Password
	...(EMAIL_PASSWORD_ENABLED && {
		emailAndPassword: {
			enabled: true,
			autoSignIn: false,
			requireEmailVerification: true,
			async sendResetPassword({ user, url, token }, request) {
				try {
					await sendPasswordResetEmail(user, url);
				} catch (error) {
					reportServerError(1301, error, { userId: user.id });
					throw error; // Re-throw so Better Auth knows it failed
				}
			},
			password: {},
			resetPasswordTokenExpiresIn: TOKEN_EXPIRATION_SECONDS,
		},
	}),

	...(EMAIL_PASSWORD_ENABLED && {
		emailVerification: {
			sendOnSignUp: true,
			sendOnSignIn: false, // Don't send on every sign-in attempt
			autoSignInAfterVerification: false,
			async sendVerificationEmail({ user, url, token }) {
				// Better Auth reuses this callback for signup verification and for
				// change-email verification (when sendChangeEmailConfirmation is omitted).
				// Distinguish via the JWT's updateTo claim so change-email copy is not the
				// signup template. Note: Better Auth's updateEmailWithoutVerification path
				// creates this token with no updateTo/requestType at all, so it is
				// indistinguishable from a signup token and always falls through to the
				// signup copy below. This is a Better Auth API gap, not something fixable here.
				const isChangeEmail = isChangeEmailVerificationToken(token);
				// With EMAIL_OTP_ENABLED, a code replaces the signup link (also on resend), so a user
				// never gets both. Change-email always stays a link. This is done here rather than with
				// the email OTP plugin's sendVerificationOnSignUp, which would also email a code to the
				// owner of an existing address on every duplicate sign-up.
				const sendCode = EMAIL_OTP_ENABLED && !isChangeEmail;
				try {
					if (isChangeEmail) {
						await sendChangeEmailVerificationEmail(user, url);
					} else if (sendCode) {
						const otp = await auth.api.createVerificationOTP({
							body: { email: user.email, type: "email-verification" },
						});
						await sendOtpEmail(user.email, otp, "email-verification");
					} else {
						await sendVerificationEmail(user, url);
					}
				} catch (error) {
					reportServerError(isChangeEmail ? 1302 : sendCode ? 1303 : 1304, error, {
						userId: user.id,
					});
					throw error;
				}
			},
			expiresIn: TOKEN_EXPIRATION_SECONDS,
		},
	}),

	plugins: [
		expo(),
		...(EMAIL_OTP_ENABLED
			? [
					emailOTP({
						storeOTP: "hashed",
						expiresIn: OTP_EXPIRATION_SECONDS,
						async sendVerificationOTP({ email, otp, type }) {
							try {
								await sendOtpEmail(email, otp, type);
							} catch (error) {
								reportServerError(1305, error, { email, otpType: type });
								throw error; // Surface the failure so Better Auth does not report success
							}
						},
					}),
				]
			: []),
		openAPI({ disableDefaultReference: true }),
		passkey({
			schema: {
				passkey: {
					modelName: "passkeys",
				},
			},
			rpID: BETTER_AUTH_RP_ID,
			rpName: BETTER_AUTH_RP_NAME,
			// Every frontend that runs passkey ceremonies under the shared RP ID must be
			// listed here. Reuse the same trusted list as CORS (ALLOWED_ORIGINS).
			origin: allowedOrigins,
			authenticatorSelection: {
				authenticatorAttachment: undefined,
				residentKey: "preferred",
				userVerification: "preferred",
			},
			registration: {
				afterVerification: async ({ verification }) => ({
					name: getAuthenticatorName(verification.registrationInfo?.aaguid),
				}),
			},
		}),
		twoFactor({
			issuer: TOTP_ISSUER_NAME,
			schema: {
				twoFactor: {
					modelName: "twoFactors",
				},
			},
		}),
		jwt({
			schema: {
				jwks: {
					modelName: "jwks",
				},
			},
			jwt: {
				issuer: SERVER_URL, // Use server URL for issuer
				// Every trusted frontend is an audience. A single origin stays a plain string so
				// deployments with one frontend keep the same aud claim as before.
				audience: allowedOrigins.length > 1 ? allowedOrigins : allowedOrigins[0],
				expirationTime: JWT_EXPIRATION_TIME,
				definePayload: async (session) => {
					// Fetch the user row and the email/password account in parallel; the two
					// queries are independent, so awaiting them sequentially only added a
					// round-trip of latency to every JWT issuance.
					const [userData, emailPasswordAccount] = await Promise.all([
						db.query.users.findFirst({
							where: (users, { eq }) => eq(users.id, session.user.id),
						}),
						db.query.accounts.findFirst({
							where: (accounts, { eq, and }) =>
								and(eq(accounts.userId, session.user.id), eq(accounts.providerId, "credential")),
						}),
					]);

					return {
						user: {
							id: session.user.id,
							// email: session.user.email,
							emailVerified: session.user.emailVerified,
							// name: session.user.name,
							isTwoFactorEnabled: userData?.twoFactorEnabled ?? false,
							isCredentialBased: !!emailPasswordAccount,
							createdAt: userData?.createdAt,
							updatedAt: userData?.updatedAt,
							image: session.user.image,
						},
					};
				},
			},
		}),
	],
	advanced: {
		// Rate limiting / session IP tracking read the client IP from this header.
		// The Hono layer already resolves the real client IP with the trusted-proxy
		// model (getClientIP) and injects it as VERIFIED_CLIENT_IP_HEADER on every
		// /api/auth/* request (see index.ts), overwriting any client-supplied value.
		// Pointing Better-Auth at that single validated IP keeps its rate-limit buckets
		// per-client and consistent with fraud-check / login-attempt logging, instead
		// of falling back to one shared bucket. We do NOT list x-forwarded-for here:
		// interpreting the forwarded chain is already handled (more strictly) upstream.
		ipAddress: {
			ipAddressHeaders: [VERIFIED_CLIENT_IP_HEADER],
		},
		crossSubDomainCookies: {
			enabled: CROSS_SUBDOMAIN_COOKIES_ENABLED === "true",
			domain: CROSS_SUBDOMAIN_COOKIES_DOMAIN,
		},
		defaultCookieAttributes: {
			// Only override attributes that are explicitly configured; leave the rest to
			// Better-Auth's (safer) defaults instead of forcing false/undefined when the
			// env var is unset.
			...(COOKIE_SAME_SITE_NORMALIZED ? { sameSite: COOKIE_SAME_SITE_NORMALIZED } : {}),
			...(COOKIE_SECURE ? { secure: COOKIE_SECURE === "true" } : {}),
			...(COOKIE_HTTP_ONLY ? { httpOnly: COOKIE_HTTP_ONLY === "true" } : {}),
			...(COOKIE_PARTITIONED ? { partitioned: COOKIE_PARTITIONED === "true" } : {}),
		},
		database: {
			generateId: false,
		},
	},

	// Custom table names for Core Drizzle ORM models
	user: {
		modelName: "users",
		...(EMAIL_PASSWORD_ENABLED && {
			// Two-step flow: first approve the change from the CURRENT inbox
			// (sendChangeEmailConfirmation below), then Better Auth sends the
			// verification link to the NEW address (handled by
			// emailVerification.sendVerificationEmail above, via isChangeEmail).
			// This closes the gap where a stolen session could otherwise start
			// a change without the victim approving from the old inbox.
			changeEmail: {
				enabled: true,
				sendChangeEmailConfirmation: async ({ user, newEmail, url }) => {
					try {
						await sendChangeEmailConfirmationEmail(user, newEmail, url);
					} catch (error) {
						reportServerError(1306, error, { userId: user.id });
						throw error;
					}
				},
			},
		}),
		// Off unless ENABLE_ACCOUNT_DELETION=true. Every deletion waits for the user to click a
		// link in an email, so OAuth-only accounts can delete too and no fresh session is needed.
		// beforeDelete clears the verification rows that have no foreign key to users.
		...(ACCOUNT_DELETION_ENABLED && {
			deleteUser: {
				enabled: true,
				deleteTokenExpiresIn: TOKEN_EXPIRATION_SECONDS,
				async sendDeleteAccountVerification({ user, url }) {
					try {
						await sendAccountDeletionEmail(user, url);
					} catch (error) {
						reportServerError(1307, error, { userId: user.id });
						throw error;
					}
				},
				async beforeDelete(user) {
					try {
						const emails = await listUserEmailAddresses(user.id, user.email);
						await deleteUserVerifications(user.id, emails);
					} catch (error) {
						reportServerError(1601, error, { userId: user.id });
						throw error; // Re-throw so the account is not deleted half-way
					}
				},
				// Runs again once the user row is gone: rows written while the delete was in progress are
				// caught here. The deletion has already happened, so a failure is reported, not thrown.
				// user_emails is gone by now, so only the primary address and the user ID are matched.
				async afterDelete(user) {
					try {
						await deleteUserVerifications(user.id, [user.email]);
					} catch (error) {
						reportServerError(1602, error, { userId: user.id });
					}
				},
			},
		}),
	},

	session: {
		modelName: "sessions",
		...(SESSION_EXPIRES_IN !== undefined && { expiresIn: SESSION_EXPIRES_IN }),
		...(SESSION_UPDATE_AGE !== undefined && { updateAge: SESSION_UPDATE_AGE }),
		...(SESSION_FRESH_AGE !== undefined && { freshAge: SESSION_FRESH_AGE }),
	},
	account: {
		modelName: "accounts",
		accountLinking: {
			allowDifferentEmails: ACCOUNT_LINKING_ALLOW_DIFFERENT_EMAILS,
		},
	},
	verification: {
		modelName: "verifications",
	},

	// With the flag off, the delete routes do not exist at all (not even a 401 to anonymous callers).
	disabledPaths: ACCOUNT_DELETION_ENABLED ? [] : ["/delete-user", "/delete-user/callback"],

	database: drizzleAdapter(db, {
		provider: "pg",
		schema: {
			users: schema.users,
			sessions: schema.sessions,
			accounts: schema.accounts,
			verifications: schema.verifications,
			twoFactors: schema.twoFactors,
			passkeys: schema.passkeys,
			jwks: schema.jwks,
			rateLimit: schema.rateLimit,
		},
	}),
});
