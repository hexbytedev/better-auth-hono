import { describe, expect, test } from "bun:test";
import { otpIdentifierPattern } from "./email-match";

// JavaScript regex with the same syntax as the Postgres ~* operator for these patterns.
const matches = (email: string, identifier: string) =>
	new RegExp(otpIdentifierPattern(email), "i").test(identifier);

describe("otpIdentifierPattern", () => {
	test("matches every OTP type Better Auth writes", () => {
		expect(matches("ada@example.com", "sign-in-otp-ada@example.com")).toBe(true);
		expect(matches("ada@example.com", "email-verification-otp-ada@example.com")).toBe(true);
		expect(matches("ada@example.com", "forget-password-otp-ada@example.com")).toBe(true);
	});

	test("ignores case", () => {
		expect(matches("ada@example.com", "sign-in-otp-ADA@Example.com")).toBe(true);
	});

	test("does not match another address that ends with this one", () => {
		expect(matches("ada@example.com", "sign-in-otp-x-ada@example.com")).toBe(false);
		expect(matches("ada@example.com", "sign-in-otp-lovelace.ada@example.com")).toBe(false);
		expect(matches("ada@example.com", "sign-in-otp-bada@example.com")).toBe(false);
	});

	test("does not let the type swallow part of another address", () => {
		expect(matches("ada@example.com", "sign-in-otp-x-otp-ada@example.com")).toBe(false);
		expect(matches("ada@example.com", "unknown-otp-ada@example.com")).toBe(false);
	});

	test("does not match a longer domain", () => {
		expect(matches("ada@example.com", "sign-in-otp-ada@example.com.evil.test")).toBe(false);
	});

	test("does not match rows that are not OTPs", () => {
		expect(matches("ada@example.com", "ada@example.com")).toBe(false);
		expect(matches("ada@example.com", "reset-password:ada@example.com")).toBe(false);
	});

	test("treats dots and plus signs in the address literally", () => {
		expect(matches("a.b+c@example.com", "sign-in-otp-a.b+c@example.com")).toBe(true);
		expect(matches("a.b+c@example.com", "sign-in-otp-aXb+c@example.com")).toBe(false);
		expect(matches("a.b+c@example.com", "sign-in-otp-a.bbc@example.com")).toBe(false);
	});
});
