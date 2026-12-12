function escapeRegex(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Postgres regex (use with ~* for case-insensitive) that matches the identifier of an email OTP row
 * for exactly this address. Better Auth names them `<type>-otp-<email>`, such as
 * `sign-in-otp-ada@example.com`. The address must run to the end, so "ada@example.com" does not
 * match the row of "x-ada@example.com" or "ada@example.com.evil.test".
 */
export function otpIdentifierPattern(email: string): string {
	return `^[a-z]+(-[a-z]+)*-otp-${escapeRegex(email)}$`;
}
