import * as ipaddr from "ipaddr.js";

/** The longest a lockout grows to: 7 days. */
export const MAX_COOLDOWN_SECONDS = 7 * 86400;

/**
 * Upper bound on tracked clients. An attacker with many addresses could otherwise
 * fill memory; past the bound the least recently failing client is forgotten.
 */
export const MAX_TRACKED_CLIENTS = 10_000;

type Entry = {
	/** Wrong logins since the first one in the current window. */
	failures: number;
	firstFailureAt: number;
	lastFailureAt: number;
	/** Lockouts so far: each one doubles the next cooldown. */
	lockouts: number;
	lockedUntil: number;
};

/**
 * The key a client is counted under: an IPv4 address on its own, an IPv6 address by
 * its /64 network (the Better Auth rate limit default), because one host usually holds
 * a whole /64 and could otherwise move to a new address after every lockout.
 * Expects the canonical form getClientIP() returns; anything else is used as given.
 */
export function lockoutKey(ip: string): string {
	if (!ipaddr.IPv6.isValid(ip)) return ip;
	const parts = ipaddr.IPv6.parse(ip).parts;
	return `${new ipaddr.IPv6([...parts.slice(0, 4), 0, 0, 0, 0]).toString()}/64`;
}

/**
 * In-memory lockout for wrong Basic Auth logins. After `maxFailures` wrong logins
 * within one base cooldown, a client is locked for
 *
 *   cooldown = min(baseCooldown * 2^(lockouts - 1), 7 days)
 *
 * so 15M grows 15M, 30M, 1H, 2H, ... until it stays at 7D. A right login clears the
 * client. A client with no wrong login for 7 days and no running lockout is forgotten.
 * The state lives in this process only: a restart clears it.
 *
 * All times are milliseconds since the epoch, passed in by the caller.
 */
export class BasicAuthLockout {
	private readonly entries = new Map<string, Entry>();

	constructor(
		private readonly maxFailures: number,
		private readonly baseCooldownSeconds: number,
	) {}

	/** Seconds until the client may try again, or 0 when it is not locked. */
	retryAfterSeconds(key: string, now: number): number {
		const entry = this.entries.get(key);
		if (!entry || entry.lockedUntil <= now) return 0;
		return Math.ceil((entry.lockedUntil - now) / 1000);
	}

	/**
	 * Counts one wrong login. Returns the cooldown in seconds when this login starts a
	 * lockout, otherwise 0.
	 */
	recordFailure(key: string, now: number): number {
		let entry = this.entries.get(key);
		if (entry && this.isStale(entry, now)) entry = undefined;
		if (!entry) {
			entry = { failures: 0, firstFailureAt: now, lastFailureAt: now, lockouts: 0, lockedUntil: 0 };
		}
		if (entry.failures > 0 && now - entry.firstFailureAt > this.baseCooldownSeconds * 1000) {
			entry.failures = 0;
		}
		if (entry.failures === 0) entry.firstFailureAt = now;
		entry.failures += 1;
		entry.lastFailureAt = now;

		let cooldownSeconds = 0;
		if (entry.failures >= this.maxFailures) {
			entry.lockouts += 1;
			entry.failures = 0;
			cooldownSeconds = Math.min(
				this.baseCooldownSeconds * 2 ** (entry.lockouts - 1),
				MAX_COOLDOWN_SECONDS,
			);
			entry.lockedUntil = now + cooldownSeconds * 1000;
		}

		// Delete and set again, so the Map's order runs from least to most recently failing.
		this.entries.delete(key);
		this.makeRoom(now);
		this.entries.set(key, entry);
		return cooldownSeconds;
	}

	/** A right login: the client starts over. */
	recordSuccess(key: string): void {
		this.entries.delete(key);
	}

	/** Clients locked out right now. */
	lockedCount(now: number): number {
		let count = 0;
		for (const entry of this.entries.values()) {
			if (entry.lockedUntil > now) count += 1;
		}
		return count;
	}

	/** Clients tracked right now, locked or not. */
	get size(): number {
		return this.entries.size;
	}

	private isStale(entry: Entry, now: number): boolean {
		return entry.lockedUntil <= now && now - entry.lastFailureAt > MAX_COOLDOWN_SECONDS * 1000;
	}

	private makeRoom(now: number): void {
		if (this.entries.size < MAX_TRACKED_CLIENTS) return;
		for (const [key, entry] of this.entries) {
			if (this.isStale(entry, now)) this.entries.delete(key);
		}
		while (this.entries.size >= MAX_TRACKED_CLIENTS) {
			const oldest = this.entries.keys().next().value;
			if (oldest === undefined) break;
			this.entries.delete(oldest);
		}
	}
}
