import { and, eq, inArray, ne, or, type SQL, sql } from "drizzle-orm";
import { db } from "../db";
import { userEmails, users, verifications } from "../db/schema";
import { otpIdentifierPattern } from "../lib/email-match";

/**
 * Every address whose OTP rows belong to this user: the primary email plus the rows in user_emails.
 * Read it before the user row is deleted, because the cascade removes user_emails. An alias that is
 * another user's primary email is left out: OTPs for it sign into that user, so they are theirs.
 */
export async function listUserEmailAddresses(
	userId: string,
	primaryEmail: string,
): Promise<string[]> {
	const rows = await db
		.select({ email: userEmails.email })
		.from(userEmails)
		.where(eq(userEmails.userId, userId));
	const aliases = [...new Set(rows.map((row) => row.email.toLowerCase()))].filter(
		(email) => email !== primaryEmail.toLowerCase(),
	);
	const takenByOthers = aliases.length
		? await db
				.select({ email: users.email })
				.from(users)
				.where(and(inArray(sql`lower(${users.email})`, aliases), ne(users.id, userId)))
		: [];
	const taken = new Set(takenByOthers.map((row) => row.email.toLowerCase()));
	return [primaryEmail.toLowerCase(), ...aliases.filter((email) => !taken.has(email))];
}

/**
 * Deletes the verification rows that belong to this user. These rows have no foreign key to users,
 * so the cascade on the user row does not remove them.
 *
 * - Rows that carry the user ID in the value: password reset links, account deletion links, 2FA
 *   challenges, passkey challenges (the ID sits inside JSON there). Identifiers are not searched
 *   for the ID: an identifier can hold someone else's email address, which may contain any text.
 * - The attempt counter of each such 2FA challenge (`2fa-attempts-<challenge>`), which holds
 *   neither the ID nor an address.
 * - Email OTP rows, which hold only the address: `<type>-otp-<email>` for each of `emails`.
 *
 * One statement, so the counter subquery still sees the challenge rows it deletes alongside.
 * @returns The number of rows deleted
 */
export async function deleteUserVerifications(userId: string, emails: string[]): Promise<number> {
	const conditions: SQL[] = [
		sql`strpos(${verifications.value}, ${userId}) > 0`,
		sql`${verifications.identifier} in (select '2fa-attempts-' || challenge.identifier from ${verifications} as challenge where strpos(challenge.value, ${userId}) > 0)`,
	];
	for (const email of emails) {
		conditions.push(sql`${verifications.identifier} ~* ${otpIdentifierPattern(email)}`);
	}
	const deleted = await db
		.delete(verifications)
		.where(or(...conditions))
		.returning({ id: verifications.id });
	return deleted.length;
}
