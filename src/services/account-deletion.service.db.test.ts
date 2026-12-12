import { describe, expect, test } from "bun:test";

// Needs a real Postgres with the schema pushed, so it skips in CI. To run it: start
// docker-compose.dev.yml, run `bun run push` against it and set TEST_DATABASE_URL.
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;

const run = crypto.randomUUID().slice(0, 8);
const userA = crypto.randomUUID();
const userB = crypto.randomUUID();
const emailA = `ada-${run}@example.com`;
const emailAWork = `ada-work-${run}@example.com`;
const emailB = `x-ada-${run}@example.com`;

const rowsOfA = [
	[`reset-password:a-${run}`, userA],
	[`delete-account-a-${run}`, userA],
	[`2fa-a-${run}`, userA],
	[`2fa-attempts-2fa-a-${run}`, "0"],
	[`passkey-a-${run}`, `{"type":"authentication","userData":{"id":"${userA}"}}`],
	[`sign-in-otp-${emailA}`, "hashed:0"],
	[`email-verification-otp-${emailA.toUpperCase()}`, "hashed:0"],
	[`forget-password-otp-${emailAWork}`, "hashed:0"],
];
const rowsOfOthers = [
	[`reset-password:b-${run}`, userB],
	[`2fa-b-${run}`, userB],
	[`2fa-attempts-2fa-b-${run}`, "0"],
	// B's address ends with A's address minus the first letters: A's pattern must not catch it.
	[`sign-in-otp-${emailB}`, "hashed:0"],
	[`sign-in-otp-${emailA}.evil.test`, "hashed:0"],
	[`unrelated-${run}`, emailA],
	// The type part must not swallow "x-otp-": this is the row of x-otp-ada@..., not of A.
	[`sign-in-otp-x-otp-${emailA}`, "hashed:0"],
	// Another person's address may contain A's ID; identifiers are not searched for it.
	[`sign-in-otp-${userA}-${run}@example.com`, "hashed:0"],
];

// Runs in a child process: other test files import src/db with a fake DATABASE_URL first, and
// the module cache would hand this test that client instead of one for TEST_DATABASE_URL.
const script = `
	const { inArray, like } = await import("drizzle-orm");
	const { db } = await import(${JSON.stringify(new URL("../db/index.ts", import.meta.url).pathname)});
	const schema = await import(${JSON.stringify(new URL("../db/schema.ts", import.meta.url).pathname)});
	const service = await import(${JSON.stringify(new URL("./account-deletion.service.ts", import.meta.url).pathname)});
	const c = JSON.parse(process.env.SCENARIO);
	const out = {};
	try {
		await db.insert(schema.users).values([
			{ id: c.userA, email: c.emailA, emailVerified: true },
			{ id: c.userB, email: c.emailB, emailVerified: true },
		]);
		await db.insert(schema.userEmails).values([
			{ userId: c.userA, email: c.emailA, primary: true, verified: true },
			{ userId: c.userA, email: c.emailAWork, verified: true },
			// A's GitHub lists B's primary address: B's OTPs for it must survive A's deletion.
			{ userId: c.userA, email: c.emailB, verified: true },
			{ userId: c.userB, email: c.emailB, primary: true, verified: true },
		]);
		const expiresAt = new Date(Date.now() + 3600000);
		await db.insert(schema.verifications).values(
			c.rows.map(([identifier, value]) => ({ identifier, value, expiresAt })),
		);
		out.emails = await service.listUserEmailAddresses(c.userA, c.emailA.toUpperCase());
		out.deleted = await service.deleteUserVerifications(c.userA, out.emails);
		const left = await db
			.select({ identifier: schema.verifications.identifier })
			.from(schema.verifications)
			.where(like(schema.verifications.identifier, "%" + c.run + "%"));
		out.left = left.map((row) => row.identifier);
	} finally {
		await db.delete(schema.users).where(inArray(schema.users.id, [c.userA, c.userB]));
		await db.delete(schema.verifications).where(like(schema.verifications.identifier, "%" + c.run + "%"));
		await db.$client.end();
	}
	console.log(JSON.stringify(out));
`;

type Outcome = { emails: string[]; deleted: number; left: string[] };

async function runScenario(databaseUrl: string): Promise<Outcome> {
	const scenario = {
		run,
		userA,
		userB,
		emailA,
		emailAWork,
		emailB,
		rows: [...rowsOfA, ...rowsOfOthers],
	};
	const proc = Bun.spawn([process.execPath, "-e", script], {
		env: { ...process.env, DATABASE_URL: databaseUrl, SCENARIO: JSON.stringify(scenario) },
		stdout: "pipe",
		stderr: "pipe",
	});
	const [out, err] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
	]);
	if ((await proc.exited) !== 0) throw new Error(`scenario failed:\n${err}`);
	return JSON.parse(out.trim().split("\n").at(-1) ?? "{}") as Outcome;
}

describe.skipIf(!TEST_DATABASE_URL)("deleteUserVerifications (real database)", () => {
	test("deletes every verification row of the user and no row of anyone else", async () => {
		const outcome = await runScenario(TEST_DATABASE_URL ?? "");

		expect(outcome.emails.sort()).toEqual([emailA, emailAWork].sort());
		expect(outcome.left.sort()).toEqual(rowsOfOthers.map(([identifier]) => identifier).sort());
		expect(outcome.deleted).toBe(rowsOfA.length);
	});
});
