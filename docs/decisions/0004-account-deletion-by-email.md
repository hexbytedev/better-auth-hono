# 0004: Account deletion by emailed link, with data removed from the database

Status: Accepted (2026-12-12).

## Decision

When `ENABLE_ACCOUNT_DELETION=true`, Better Auth's `user.deleteUser` is enabled with a `sendDeleteAccountVerification`
callback. Every deletion waits for the user to click a link in an email sent to the account's address. The link expires
after `TOKEN_EXPIRATION_SECONDS`. The flag is off by default, and with it off the delete routes are disabled
(`disabledPaths`), so they return 404 to everyone.

Deletion is permanent and hard. Before the user row is removed, `beforeDelete` deletes the user's verification rows
(`src/services/account-deletion.service.ts`):

- rows that carry the user ID in the value (reset links, delete links, 2FA and passkey challenges);
- the attempt counter of each such 2FA challenge, which holds neither the ID nor an address;
- email OTP rows named exactly `<type>-otp-<address>`, where `<type>` is one of `OTP_TYPES`
  (`src/lib/email-templates.ts`), for the primary address and every row in `user_emails`, read before the cascade
  removes them. A `user_emails` address that is another user's primary email is skipped: OTPs for it sign into that
  user, so they are theirs.

Every match is exact on purpose, so another person's rows survive:

- "contains the address" also deleted the rows of addresses that end with this one (`x-ada@example.com`);
- an open-ended type let `sign-in-otp-x-otp-ada@example.com`, the row of `x-otp-ada@example.com`, match;
- searching identifiers for the user ID matched another person's address that contains the ID.

Requests for the email are limited to 3 per 10 minutes per IP (`rateLimit.customRules`), because each request sends an
email and a stolen session could otherwise flood the inbox under the general limit. If that cleanup fails, the account is not
deleted. The rest is removed by the database cascade: sessions, accounts, passkeys, two-factor data and emails.

## Why

- A legal duty to delete the account needs proof that the request came from the account owner. The emailed link proves
  control of the inbox and the signed-in session, and it is one click.
- The same path works for OAuth-only accounts, which have no password, and the user does not need a fresh session.
  Without the callback, Better Auth would fall back to a password check or a fresh-session check, and OAuth-only users
  with an old session would be locked out. So `SESSION_FRESH_AGE` never gates deletion: a session three days old,
  past the default one-day window, still deleted the account through the link.
- Verification rows have no foreign key to users, so the cascade does not reach them. Password reset links, delete
  links and OTP codes carry the user's ID or address in their identifier or value. Leaving them would keep personal data
  after the account is gone.

## What is removed

| Data | Where | How |
| :--- | :--- | :--- |
| User row | `users` | Better Auth delete |
| Sessions, accounts (including stored OAuth tokens), passkeys, two-factor secrets, linked emails | `sessions`, `accounts`, `passkeys`, `two_factors`, `user_emails` | Foreign key cascade |
| Password reset, delete-confirmation, 2FA challenge and OTP rows for the user | `verifications` | `beforeDelete`: user ID, the 2FA attempt counters, and exact OTP identifiers for each of the user's addresses |

Not removed by this change:

- Emails already sent through Resend, and Resend's own logs.
- Error reports already sent to Sentry. They hold the user ID only, never the email address (decision 0002).
- Log lines already written by the server.
- JWTs already issued by `/api/auth/token`. A signed JWT cannot be recalled, so it stays valid until it expires
  (`JWT_EXPIRATION_TIME`). A service that trusts the JWT alone keeps accepting a deleted user for up to that long.
  Keep the expiry short, or have the service check the session for actions that matter.

## Rejected alternatives

- **Password or fresh session only.** OAuth-only users with an old session could not delete their account. The fresh
  session check also depends on `SESSION_FRESH_AGE`, which operators may set differently.
- **Anonymize instead of delete.** Keeps rows that link to the person, so it does not meet a deletion duty.
- **Delete the user row only.** Leaves verification rows with the address in them.
- **Clean up only after the user is deleted.** If the cleanup failed then, the account would already be gone and the rows would stay until they expire. Cleaning up before the delete keeps a failure from leaving the account half-deleted; the after-delete pass only catches rows written during the delete.

## Consequences

- Turning the flag on requires working email delivery, since the link is the only way to confirm.
- A new `account-deletion` email template and subject exist (`templates/email`), and the startup check requires the link
  and the expiry in it.
- New error codes: 1307 (sending the email), 1601 (cleanup failed, deletion aborted) and 1602 (cleanup after deletion failed, reported only).
- Verification rows are cleared before and after the user row is deleted, so rows written during the delete are removed too.
  The two steps are not one transaction: if the user delete fails after the cleanup, the account stays and only its
  pending links and codes are gone.
- A new flow that stores rows keyed by email in another shape needs a new pattern in the service and a row in
  `src/services/account-deletion.service.db.test.ts`, which runs against a real Postgres (locally; it skips in CI).
- Several deletion links can be live at once (one per request, at most 3 per 10 minutes). Each still needs the
  owner's inbox and signed-in session.
- A deletion link fails for anyone but its owner. When another signed-in user opens it, Better Auth also discards the
  token, so the owner has to request a new link.
- A future data store that holds user data must be added to `deleteUserVerifications` or to the cascade, and this
  decision updated.
