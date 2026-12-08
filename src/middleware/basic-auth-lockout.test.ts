import { describe, expect, test } from "bun:test";
import {
	BasicAuthLockout,
	lockoutKey,
	MAX_COOLDOWN_SECONDS,
	MAX_TRACKED_CLIENTS,
} from "./basic-auth-lockout";

const BASE = 900; // 15M
const MINUTE = 60_000;
const DAY = 86_400_000;

/** Wrong logins until one starts a lockout; returns that cooldown in seconds. */
function lockOut(lockout: BasicAuthLockout, key: string, now: number, failures = 3): number {
	let cooldown = 0;
	for (let i = 0; i < failures; i++) cooldown = lockout.recordFailure(key, now);
	return cooldown;
}

describe("lockoutKey", () => {
	test("keeps an IPv4 address, and anything that is not IPv6, as it is", () => {
		expect(lockoutKey("203.0.113.9")).toBe("203.0.113.9");
		expect(lockoutKey("unknown")).toBe("unknown");
	});

	test("groups an IPv6 address by its /64 network", () => {
		expect(lockoutKey("2001:db8:1:2:aaaa:bbbb:cccc:dddd")).toBe("2001:db8:1:2::/64");
		expect(lockoutKey("2001:db8:1:2::1")).toBe(lockoutKey("2001:db8:1:2::ffff"));
		expect(lockoutKey("2001:db8:1:3::1")).not.toBe(lockoutKey("2001:db8:1:2::1"));
		expect(lockoutKey("::1")).toBe("::/64");
	});
});

describe("BasicAuthLockout", () => {
	test("the third wrong login starts a lockout of the base cooldown", () => {
		const lockout = new BasicAuthLockout(3, BASE);
		expect(lockout.recordFailure("a", 0)).toBe(0);
		expect(lockout.recordFailure("a", 0)).toBe(0);
		expect(lockout.retryAfterSeconds("a", 0)).toBe(0);
		expect(lockout.recordFailure("a", 0)).toBe(BASE);
		expect(lockout.retryAfterSeconds("a", 0)).toBe(BASE);
		expect(lockout.retryAfterSeconds("a", 10 * MINUTE)).toBe(300);
		expect(lockout.retryAfterSeconds("a", 15 * MINUTE)).toBe(0);
	});

	test("the failure count follows the configured maximum", () => {
		const lockout = new BasicAuthLockout(1, BASE);
		expect(lockout.recordFailure("a", 0)).toBe(BASE);
	});

	test("clients are counted apart", () => {
		const lockout = new BasicAuthLockout(3, BASE);
		lockOut(lockout, "a", 0);
		expect(lockout.retryAfterSeconds("b", 0)).toBe(0);
		expect(lockout.recordFailure("b", 0)).toBe(0);
	});

	test("a right login clears the failures and the growth", () => {
		const lockout = new BasicAuthLockout(3, BASE);
		lockout.recordFailure("a", 0);
		lockout.recordFailure("a", 0);
		lockout.recordSuccess("a");
		expect(lockout.recordFailure("a", 0)).toBe(0);
		expect(lockout.recordFailure("a", 0)).toBe(0);

		lockOut(lockout, "b", 0);
		lockout.recordSuccess("b");
		expect(lockOut(lockout, "b", 20 * MINUTE)).toBe(BASE);
	});

	test("wrong logins further apart than the base cooldown do not add up", () => {
		const lockout = new BasicAuthLockout(3, BASE);
		lockout.recordFailure("a", 0);
		lockout.recordFailure("a", MINUTE);
		expect(lockout.recordFailure("a", 16 * MINUTE)).toBe(0);
		expect(lockout.recordFailure("a", 17 * MINUTE)).toBe(0);
		expect(lockout.recordFailure("a", 18 * MINUTE)).toBe(BASE);
	});

	test("each new lockout doubles the cooldown, up to 7 days", () => {
		const lockout = new BasicAuthLockout(3, BASE);
		const cooldowns: number[] = [];
		let now = 0;
		for (let i = 0; i < 12; i++) {
			const cooldown = lockOut(lockout, "a", now);
			cooldowns.push(cooldown);
			now += cooldown * 1000;
		}
		expect(cooldowns).toEqual([
			900,
			1800,
			3600,
			7200,
			14400,
			28800,
			57600,
			115200,
			230400,
			460800,
			MAX_COOLDOWN_SECONDS,
			MAX_COOLDOWN_SECONDS,
		]);
	});

	test("a client is forgotten after 7 days without a wrong login", () => {
		const lockout = new BasicAuthLockout(3, BASE);
		lockOut(lockout, "a", 0);
		expect(lockOut(lockout, "a", 7 * DAY)).toBe(2 * BASE);
		expect(lockOut(lockout, "a", 14 * DAY + 2 * BASE * 1000 + 1)).toBe(BASE);
	});

	test("lockedCount counts the clients locked right now", () => {
		const lockout = new BasicAuthLockout(3, BASE);
		lockOut(lockout, "a", 0);
		lockOut(lockout, "b", 0);
		lockout.recordFailure("c", 0);
		expect(lockout.lockedCount(0)).toBe(2);
		expect(lockout.lockedCount(15 * MINUTE)).toBe(0);
	});

	test("memory stays bounded; the least recently failing client goes first", () => {
		const lockout = new BasicAuthLockout(3, BASE);
		lockOut(lockout, "first", 0);
		for (let i = 0; i < MAX_TRACKED_CLIENTS; i++) lockout.recordFailure(`k${i}`, 0);
		expect(lockout.size).toBe(MAX_TRACKED_CLIENTS);
		expect(lockout.retryAfterSeconds("first", 0)).toBe(0);
		expect(lockout.retryAfterSeconds(`k${MAX_TRACKED_CLIENTS - 1}`, 0)).toBe(0);
	});

	test("forgotten clients are removed before a recent one is dropped", () => {
		const lockout = new BasicAuthLockout(3, BASE);
		for (let i = 0; i < MAX_TRACKED_CLIENTS - 1; i++) lockout.recordFailure(`old${i}`, 0);
		lockOut(lockout, "recent", 8 * DAY);
		lockout.recordFailure("new", 8 * DAY);
		expect(lockout.size).toBe(2);
		expect(lockout.retryAfterSeconds("recent", 8 * DAY)).toBe(BASE);
	});
});
