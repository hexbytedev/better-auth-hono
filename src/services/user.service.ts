// src/services/user.service.ts

import { asc, eq, type SQL } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db";
import { users } from "../db/schema";

/**
 * User Response Schema - Controls what data is returned to clients
 * Only exposes safe, necessary user information
 */
export const UserResponseSchema = z.object({
	id: z.uuid(),
	email: z.email(),
	name: z.string().nullable(),
	image: z.string().nullable(),
	emailVerified: z.boolean(),
	twoFactorEnabled: z.boolean(),
});

export type UserResponse = z.infer<typeof UserResponseSchema>;

type SafeUserRow = {
	id: string;
	email: string;
	name: string | null;
	image: string | null;
	emailVerified: boolean;
	twoFactorEnabled: boolean;
};

/**
 * Transform database user to safe response format
 */
function transformUserToResponse(dbUser: SafeUserRow): UserResponse {
	return {
		id: dbUser.id,
		email: dbUser.email,
		name: dbUser.name,
		image: dbUser.image,
		emailVerified: dbUser.emailVerified,
		twoFactorEnabled: dbUser.twoFactorEnabled,
	};
}

const safeUserColumns = {
	id: users.id,
	email: users.email,
	name: users.name,
	image: users.image,
	emailVerified: users.emailVerified,
	twoFactorEnabled: users.twoFactorEnabled,
};

/**
 * Shared user lookup: fetch a single user by an arbitrary WHERE condition and
 * shape it through the safe response transform. Centralizes the select list
 * and not-found handling shared by the public lookups below. A database error
 * propagates: the route reports it once, with its own error code.
 *
 * @param where - Drizzle WHERE condition selecting at most one user
 */
async function findUser(where: SQL): Promise<UserResponse | null> {
	const user = await db.select(safeUserColumns).from(users).where(where).limit(1);

	if (!user[0]) {
		return null;
	}

	// Transform to safe response format
	return transformUserToResponse(user[0]);
}

/**
 * Get user by email address
 *
 * @param email - User's email address
 * @returns Promise<UserResponse | null> - User data or null if not found
 *
 * @example
 * ```typescript
 * const user = await getUserByEmail("user@example.com");
 * // Returns: { id, email, name, image, emailVerified, twoFactorEnabled }
 * ```
 */
export async function getUserByEmail(email: string): Promise<UserResponse | null> {
	return findUser(eq(users.email, email.trim().toLowerCase()));
}

/**
 * Get user by ID
 *
 * @param userId - User's unique identifier (UUID v7)
 * @returns Promise<UserResponse | null> - User data or null if not found
 *
 * @example
 * ```typescript
 * const user = await getUserById("01234567-89ab-cdef-0123-456789abcdef");
 * // Returns: { id, email, name, image, emailVerified, twoFactorEnabled }
 * ```
 */
export async function getUserById(userId: string): Promise<UserResponse | null> {
	return findUser(eq(users.id, userId));
}

/**
 * List users, oldest first, one page at a time
 *
 * @param limit - Max users to return
 * @param offset - Users to skip
 * @returns The page of users, and whether more exist after it
 */
export async function listUsers(
	limit: number,
	offset: number,
): Promise<{ users: UserResponse[]; hasNext: boolean }> {
	// Fetch one extra row to know if there is a next page without a COUNT(*).
	// A database error propagates: the route reports it with its error code.
	const rows = await db
		.select(safeUserColumns)
		.from(users)
		.orderBy(asc(users.id))
		.limit(limit + 1)
		.offset(offset);

	return {
		users: rows.slice(0, limit).map(transformUserToResponse),
		hasNext: rows.length > limit,
	};
}
