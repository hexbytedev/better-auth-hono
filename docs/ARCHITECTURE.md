# Architecture

Read this when you need the boot order, the auth hooks, the database layer or the deployment model.

This is a deployable Better Auth server wrapped in Hono. Better Auth stays unmodified; all customization lives in
the integration layer around it (see `docs/decisions/0001-keep-better-auth-unmodified.md`).

## Boot sequence (`src/index.ts`)

The import order matters and is commented in the file:

1. `import "dotenv/config"` populates `process.env`.
2. `import "./instrument"` runs `initSentry()` (`src/lib/sentry.ts`) before any other module loads. ES modules run
   in import order, so a `Sentry.init` call in the body of `index.ts` would run only after all imports.
3. All other imports follow. `checkEnv()` then runs before the server starts.

`checkEnv()` is the fail-fast gate. The helpers in `src/lib/env.ts` (`requireEnv`, `envWithDefault`, `optionalEnv`)
run at module scope, so every missing required var is collected and reported at once.

## Auth core (`src/auth.ts`)

The single `betterAuth({...})` config object is the core of the app.

- **Feature flags by env presence.** Google, GitHub and email/password are spread into the config only when their
  env vars are set. Email OTP is opt-in with `EMAIL_OTP_ENABLED=true`. The active auth surface depends on the env.
- **`hooks.before`** runs fraud screening when `FRAUD_CHECK_API_URL` is set, on `/sign-up/email` and on
  `/sign-in/email-otp` (which creates the account if it does not exist).
  - The email check is fail-closed: the API must answer HTTP 200, otherwise the sign-up is blocked with
    `APIError`, also when the API is unreachable.
  - The IP check is a secondary signal. It blocks only on an explicit threat verdict and is fail-open otherwise.
  - Emails and IPs are masked before logging.
- **`hooks.after`** reconciles a GitHub user's verified emails into `user_emails` after OAuth sign-in (insert,
  update flags, prune stale and noreply rows). Each step has its own `try/catch` and `reportServerError`.
- **Plugins:** `expo`, `openAPI`, `passkey`, `twoFactor`, `jwt` and, when enabled, `emailOTP`.
  - `openAPI` has its default page disabled. Its schema is rendered by the unified `/api/docs` Scalar page.
  - `passkey` names credentials from the authenticator AAGUID (`getAuthenticatorName`).
  - `twoFactor` takes its TOTP issuer from `TOTP_ISSUER_NAME`.
  - `jwt` adds the claims `isTwoFactorEnabled` and `isCredentialBased` in `definePayload`, for downstream services.
- Better Auth's model names map to the custom tables (`users`, `sessions`, `accounts`, ...). `generateId: false`
  lets the schema generate UUIDv7 IDs.

## Database (`src/db/`)

Drizzle ORM over a `pg` Pool. `schema.ts` defines every table with UUIDv7 primary keys and indexes tuned for
lookups. Better Auth's tables live there next to the custom `user_emails` table. To change the schema, edit
`schema.ts` and run `bun run push`; `bun run generate` optionally records versioned SQL in `drizzle/`. The steps
are in `.claude/skills/db-migration/SKILL.md`.

## Internal user API (`src/routes/users.route.ts`, `src/services/user.service.ts`)

A lookup API behind Basic Auth: `GET /api/users` (paged with `limit` and `offset`), `GET /api/users/id/:id` and
`POST /api/users/email`. It is mounted only when `API_AUTH_USER` and `API_AUTH_PASSWORD` are both set; otherwise
these paths answer 503. The service shapes every response through `UserResponseSchema`, so passwords and tokens
never leave the server.

## Middleware (`src/middleware/api-key.middleware.ts`)

- `validateBasicAuth` compares credentials in constant time (`timingSafeEqual` through `safeCompare`).
- `API_ALLOWED_IPS` (comma-separated, CIDR allowed) adds an IP whitelist on top of Basic Auth. It has no effect
  without Basic Auth.
- Without `API_ALLOWED_IPS`, `BasicAuthLockout` (`basic-auth-lockout.ts`) locks an IP after
  `BASIC_AUTH_MAX_FAILURES` wrong logins: HTTP 429 with `Retry-After` for `BASIC_AUTH_COOLDOWN`, doubling on each
  repeat up to 7 days. It keys IPv6 by /64 network, keeps its state in process memory (at most 10,000 IPs) and
  answers a locked IP before it checks the credentials. With the whitelist set it is off.
- `getClientIP()` reads the TCP socket address. It trusts `X-Real-IP` or `X-Forwarded-For` only when the
  connection comes from a `TRUSTED_PROXIES` entry (exact IP or CIDR, IPv4 or IPv6, matched with `ipaddr.js`).
  The reverse proxy is the trust boundary. Behind Cloudflare, nginx restores the visitor IP and sends it as
  `X-Real-IP` (see "Running behind nginx / Cloudflare" in the README).
- `getClientIP()` returns each IP in one form (IPv6 compressed, IPv4-mapped IPv6 as IPv4, any port dropped) and
  treats a header value that is not an IP as missing. `src/index.ts` passes the result to Better Auth in
  `x-verified-client-ip`, the only header its rate limiter reads. Better Auth puts requests whose IP it cannot
  parse into one shared counter per path, so only a real IP may reach it.

## Email (`src/lib/email.ts`, `src/lib/email-templates.ts`)

- All email goes through Resend. `getResend()` creates the client lazily, so the module can load before
  `checkEnv()` validates `RESEND_API_KEY`.
- HTML and subjects come from Handlebars files. Defaults are in `templates/email/`; `EMAIL_TEMPLATES_DIR` points
  at a per-project folder that is searched first, with a per-file fallback to the defaults.
- Templates are compiled and validated at module load. A broken template stops the boot.
- A failed send throws `EmailSendError`; the caller in `src/auth.ts` reports it once with a 13xx code.
- Adding an email kind: a new entry in `EMAIL_KINDS`, a subject in `config.json`, a `.hbs` file and a `send...`
  function in `email.ts` that calls `sendTemplatedEmail`. The template contract is `templates/email/README.md`.

## Config and redaction

- `src/config/app.config.ts`: CORS origins (`getAllowedOrigins`), port and host parsing with validation,
  token and OTP expiry, the session timers (`SESSION_EXPIRES_IN`, `SESSION_UPDATE_AGE`, `SESSION_FRESH_AGE`) and
  the rate limit (`RATE_LIMIT`, requests per unit such as `100M` for 100 per minute).
- `src/lib/redaction.ts`: `maskEmail`, `maskIpAddress`. `src/lib/scrub.ts`: scrubs free text, paths and IDs.

## Error reporting

Request-time errors go through `src/lib/error-reporting.ts` with a code from `src/lib/error-codes.ts`. Sentry
(`src/lib/sentry.ts`) turns off all data collection and strips events in `beforeSend`. Details:
`docs/ERROR-REPORTING.md`. Every remaining `console.*` call: `docs/CONSOLE-LOGS.md`.

## Deployment

One Docker image, `better-auth-hono`, serves the app and sets up the schema. `docker-entrypoint.sh` picks the mode
from the container command:

- no command or `app`: start the server (`bun dist/index.js`);
- `push`: run `drizzle-kit push`, the only supported way to set up and update the schema (see
  `docs/decisions/0003-push-for-schema-updates.md`);
- anything else: run that command as given (for example `sh`).

The `runner` stage builds from `base`, so `drizzle-kit` is present in the image, with `drizzle.config.ts` and
`src/db/schema.ts`.
`docker-compose.yml` runs the image twice: a one-shot `push` service that the app service depends on. The
`build-and-push.yml` workflow builds the image on a tag push or a manual dispatch.

## Testing

`src/index.smoke.test.ts` boots the real app through a dynamic `import("./index")`. It injects a full fake env and
clears optional keys to exercise the disabled paths (Basic Auth off returns 503, and so on). Which behavior has a
test, and which does not, is listed in `docs/harness/capabilities.md`.
