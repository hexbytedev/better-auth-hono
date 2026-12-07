// lib/env.ts

const missing = new Set<string>();

// Flipped by checkEnv().
let checked = false;

/**
 * Reads a required environment variable.
 *
 * When the variable is unset, the name is accumulated into `missing` (so
 * `checkEnv()` can report every missing var at once) and an **empty string** is
 * returned instead of throwing. This is deliberate: it lets the whole module
 * graph import successfully so a single aggregated error is printed at startup,
 * rather than the process dying on the first missing var.
 *
 * CONTRACT: because `checkEnv()` runs *after* the modules that call this at
 * module scope have already been imported, the `""` placeholder must be inert.
 * Module-scope consumers of a `requireEnv` value must not trigger side effects
 * on it before `checkEnv()` exits (e.g. no eager network/DB connections, no
 * option validation that throws on `""`, no writing the placeholder anywhere
 * observable). Defer such work behind a lazy getter (see `getResend()` in
 * `lib/email.ts`) so it never executes with placeholder config.
 *
 * The accumulate-and-defer path only applies *before* `checkEnv()` runs. A miss
 * after the gate has already passed (a lazily/dynamically imported module, a
 * worker, a request-scope caller) can no longer be reported, so it throws
 * immediately instead of silently returning a placeholder.
 */
export function requireEnv(name: string): string {
	const value = process.env[name]?.trim();
	if (!value) {
		if (checked) {
			throw new Error(
				`Required env var ${name} accessed after checkEnv() but is not set. ` +
					`Call requireEnv at module scope so it is validated by the startup gate.`,
			);
		}
		missing.add(name);
		return "";
	}
	return value;
}

export function envWithDefault(name: string, defaultVal: string): string {
	const value = process.env[name]?.trim();
	if (!value) {
		console.log(`[ENV] ${name} not set, using default: "${defaultVal}"`);
		return defaultVal;
	}
	return value;
}

export function optionalEnv(name: string): string | undefined {
	const value = process.env[name]?.trim();
	return value || undefined;
}

// Problems with values that are set but unusable (bad format, out of range).
// Reported by checkEnv() together with the missing vars.
const invalid: string[] = [];

export function invalidEnv(message: string): void {
	invalid.push(message);
}

export function invalidEnvMessages(): readonly string[] {
	return invalid;
}

export function checkEnv(): void {
	checked = true;
	if (missing.size === 0 && invalid.length === 0) return;

	const sections: string[] = [];

	if (missing.size > 0) {
		const vars = Array.from(missing).sort();
		const label = vars.length === 1 ? "variable is" : "variables are";
		sections.push(
			`  ${vars.length} required environment ${label} missing:\n${vars.map((v) => `    · ${v}`).join("\n")}`,
		);
	}

	if (invalid.length > 0) {
		const label = invalid.length === 1 ? "value is" : "values are";
		sections.push(
			`  ${invalid.length} environment ${label} invalid:\n${invalid.map((m) => `    · ${m}`).join("\n")}`,
		);
	}

	console.error(
		`\n${sections.join("\n\n")}\n\n  Fix them in .env.local or the environment and restart.\n  See .env.sample for the full list of available variables.\n`,
	);
	process.exit(1);
}
