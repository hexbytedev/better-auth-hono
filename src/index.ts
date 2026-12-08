// src/index.ts

// Load environment variables FIRST
import "dotenv/config";

// Initialize Sentry SECOND (see src/instrument.ts and src/lib/sentry.ts)
import "./instrument";

// Now import everything else
import { Scalar } from "@scalar/hono-api-reference";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { HTTPException } from "hono/http-exception";
import { auth } from "./auth";
import {
	BASIC_AUTH_COOLDOWN,
	BASIC_AUTH_MAX_FAILURES,
	getAllowedOrigins,
	getAppHost,
	getAppPort,
} from "./config/app.config";
import { checkEnv } from "./lib/env";
import { reportServerError } from "./lib/error-reporting";
import {
	getClientIP,
	isBasicAuthEnabled,
	isLockoutEnabled,
	VERIFIED_CLIENT_IP_HEADER,
} from "./middleware/api-key.middleware";
import usersRoute from "./routes/users.route";

// Validate all required environment variables before starting the server
checkEnv();

const allowedOrigins = getAllowedOrigins();

console.log("Allowed Origins:", allowedOrigins);
console.log("App Port:", getAppPort());
console.log("App Host:", getAppHost() || "default");

// Log Basic Auth status
if (isBasicAuthEnabled) {
	console.log("✅ Basic Authentication: ENABLED");
	console.log("   Protected routes: /api/users/* are accessible with credentials");
	if (isLockoutEnabled) {
		console.log(
			`   Lockout: ${BASIC_AUTH_MAX_FAILURES} wrong logins lock an IP for ${BASIC_AUTH_COOLDOWN}s, doubling on each repeat up to 7 days`,
		);
	} else {
		console.log("   Lockout: off, API_ALLOWED_IPS admits only the listed IPs");
	}
} else {
	console.log("⚠️  Basic Authentication: DISABLED");
	console.log("   API_AUTH_USER or API_AUTH_PASSWORD not configured");
	console.log("   Protected routes: /api/users/* are NOT mounted");
}

// strict: false so /api/users/ (what Scalar calls for the list route) matches /api/users.
const app = new Hono({ strict: false });

// Anything a route handler throws and does not handle itself. Hono's default
// handler would print the raw error; this reports it with a code instead.
app.onError((err, c) => {
	if (err instanceof HTTPException) return err.getResponse();
	reportServerError(1001, err, { method: c.req.method, path: c.req.path });
	return c.json(
		{ success: false, error: "Internal server error", message: "An unexpected error occurred" },
		500,
	);
});

// --- CORS Middleware ---
app.use(
	"/*",
	cors({
		origin: (origin) => {
			// Allow requests with no origin (like mobile apps or curl)
			if (!origin) return origin;
			// Check if origin is in allowed list
			if (allowedOrigins.includes(origin)) {
				return origin;
			}
			return null;
		},
		allowHeaders: ["Content-Type", "Authorization"],
		allowMethods: ["POST", "GET", "OPTIONS"],
		exposeHeaders: ["Content-Length"],
		maxAge: 600,
		credentials: true,
	}),
);

// --- Mount Better Auth ---
app.on(["POST", "GET"], "/api/auth/*", (c) => {
	// Resolve the real client IP with the trusted-proxy model and inject it as a
	// server-set header, overwriting any client-supplied value, so auth hooks
	// (e.g. fraud screening) read a validated IP instead of spoofable headers.
	const headers = new Headers(c.req.raw.headers);
	headers.set(VERIFIED_CLIENT_IP_HEADER, getClientIP(c));
	const req = new Request(c.req.raw, { headers });
	return auth.handler(req);
});

// --- User routes (conditionally mounted) ---
if (isBasicAuthEnabled) {
	app.route("/api/users", usersRoute);
} else {
	// Return 503 Service Unavailable for user routes when Basic Auth is not configured
	app.all("/api/users/*", (c) => {
		return c.json(
			{
				success: false,
				error: "Service Unavailable",
				message: "User API endpoints are disabled. Basic authentication is not configured.",
			},
			503,
		);
	});
}

// --- Health Check Endpoint ---
app.get("/api/health", (c) => {
	return c.json({
		status: "ok",
		timestamp: new Date().toISOString(),
		uptime: process.uptime(),
	});
});

// --- Unified API Docs (Better Auth + Internal User API) ---
app.get(
	"/api/docs",
	Scalar({
		pageTitle: "API Reference",
		theme: "deepSpace",
		sources: [
			{ url: "/api/auth/open-api/generate-schema", title: "Auth" },
			...(isBasicAuthEnabled
				? [{ url: "/api/users/openapi.json", title: "Internal User API" }]
				: []),
		],
	}),
);

// --- Root Endpoint ---
app.get("/", (c) => {
	const baseUrl = c.req.url;

	const links = [
		{
			text: "API Documentation",
			href: new URL("/api/docs", baseUrl).href,
		},
	];

	return c.json({
		message: "Hello Hono x Better Auth!",
		description: "This is a simple example of a Hono x Better Auth application.",
		basicAuth: isBasicAuthEnabled ? "enabled" : "disabled",
		links,
	});
});

// Export for Bun
export default {
	port: getAppPort(),
	// `hostname` is Bun's documented (and typed) serve option for the bind address,
	// fed by APP_HOST. Bun also accepts a Node-style `host` alias at runtime, but we
	// use the documented key.
	hostname: getAppHost(),
	fetch: app.fetch,
};
