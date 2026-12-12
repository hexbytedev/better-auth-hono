/**
 * Every server-side error and warning has a fixed code. The console line and
 * the Sentry issue start with it (`[E1107]`, `E1107`); a warning line starts
 * with `W` (`[W1101]`). Search the repo for the number to find the one place
 * it is raised. Never reuse or renumber a code; add new ones at the end of
 * their area's block of 100.
 *
 * 1000 core (app, database), 1100 fraud check (sign-up), 1200 GitHub email
 * sync (OAuth), 1300 transactional email, 1400 internal user API,
 * 1500 Basic Auth and client IP (security).
 *
 * See docs/ERROR-REPORTING.md.
 */
export const ERROR_CODES = {
	// 1000 core
	1001: "src/index.ts app.onError(): unhandled error in a route handler",
	1002: "src/db/index.ts pool.on('error'): an idle Postgres client lost its connection",

	// 1100 fraud check, auth.ts hooks.before (/sign-up/email, /sign-in/email-otp)
	1101: "src/auth.ts hooks.before: fraud API did not allow the email, sign-up blocked",
	1102: "src/auth.ts hooks.before: public email domain, sign-up blocked (BLOCK_PUBLIC_DOMAIN_SIGNUP)",
	1103: "src/auth.ts hooks.before: fraud API flagged the IP as a threat, sign-up blocked",
	1104: "src/auth.ts hooks.before: fraud API IP check answered non-200, sign-up allowed",
	1105: "src/auth.ts hooks.before: fraud API IP check failed, sign-up allowed (fail-open)",
	1106: "src/auth.ts hooks.before: client IP unknown, IP check skipped",
	1107: "src/auth.ts hooks.before: fraud API unreachable or answered badly, sign-up blocked (fail-closed)",

	// 1200 GitHub email sync, auth.ts hooks.after (/callback/github)
	1201: "src/auth.ts hooks.after: GitHub GET /user/emails answered an error",
	1202: "src/auth.ts hooks.after: storing the GitHub emails in user_emails failed",
	1203: "src/auth.ts hooks.after: fetching or reading the GitHub emails failed",

	// 1300 transactional email (Resend), callbacks in auth.ts
	1301: "src/auth.ts emailAndPassword.sendResetPassword: sending the password reset email failed",
	1302: "src/auth.ts emailVerification.sendVerificationEmail: sending the change-email verification link failed",
	1303: "src/auth.ts emailVerification.sendVerificationEmail: creating or sending the sign-up verification code failed",
	1304: "src/auth.ts emailVerification.sendVerificationEmail: sending the sign-up verification link failed",
	1305: "src/auth.ts emailOTP.sendVerificationOTP: sending the OTP email failed",
	1306: "src/auth.ts user.changeEmail.sendChangeEmailConfirmation: sending the change-email confirmation failed",
	1307: "src/auth.ts user.deleteUser.sendDeleteAccountVerification: sending the account deletion email failed",

	// 1600 account deletion, auth.ts user.deleteUser
	1601: "src/auth.ts user.deleteUser.beforeDelete: removing the user's verification rows failed, deletion aborted",
	1602: "src/auth.ts user.deleteUser.afterDelete: removing the user's verification rows failed after the account was deleted",

	// 1400 internal user API, routes/users.route.ts
	1401: "POST /api/users/email: looking up the user by email failed",
	1402: "GET /api/users/id/:id: looking up the user by ID failed",
	1403: "GET /api/users: listing users failed",

	// 1500 Basic Auth and client IP, middleware/api-key.middleware.ts
	1501: "src/middleware/api-key.middleware.ts getClientIP(): no TCP source, fell back to X-Real-IP without proxy validation",
	1502: "src/middleware/api-key.middleware.ts validateBasicAuth: client IP not in API_ALLOWED_IPS",
	1503: "src/middleware/api-key.middleware.ts validateBasicAuth: wrong Basic Auth credentials",
	1504: "src/middleware/api-key.middleware.ts validateBasicAuth: processing the Basic Auth header failed",
	1505: "src/middleware/api-key.middleware.ts validateBasicAuth: too many wrong Basic Auth logins, client IP locked out",
} as const satisfies Record<number, string>;

export type ErrorCode = keyof typeof ERROR_CODES;
