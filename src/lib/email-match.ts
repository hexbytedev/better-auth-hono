import { OTP_TYPES } from "./email-templates";

function escapeRegex(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const OTP_TYPE_ALTERNATION = OTP_TYPES.map(escapeRegex).join("|");

/**
 * Postgres regex (use with ~* for case-insensitive) that matches the identifier of an email OTP row
 * for exactly this address. Better Auth names them `<type>-otp-<email>`, such as
 * `sign-in-otp-ada@example.com`. The type must be one of OTP_TYPES: an open-ended type would let
 * "ada@example.com" match `sign-in-otp-x-otp-ada@example.com`, the row of "x-otp-ada@example.com".
 * The address must run to the end, so the row of "ada@example.com.evil.test" does not match either.
 */
export function otpIdentifierPattern(email: string): string {
	return `^(${OTP_TYPE_ALTERNATION})-otp-${escapeRegex(email)}$`;
}
