# Upgrade notes: next release (unreleased)

Audience: operators who run the Docker image. Add each change that operators must know about here, in the same
change. When the tag is pushed, rename this file to `v<version>.md` and start a new `unreleased.md`. See
`v0.0.18.md` for the sections to use.

## Required actions

None yet.

## Behavior changes

- New, off by default: account deletion. With `ENABLE_ACCOUNT_DELETION=true`, a signed-in user can delete their account
  (`POST /api/auth/delete-user`). The server emails a link to the account's address and deletes the account only when the
  link is clicked. With the flag off, those routes do not exist.
- Deleting an account removes its sessions, accounts, passkeys, two-factor data and emails, and the password reset,
  delete-confirmation, 2FA challenge and OTP rows that belong to it. It is permanent.
- A user can ask for at most 3 deletion emails per 10 minutes from one IP address; further requests get 429.

## Env changes

- `ENABLE_ACCOUNT_DELETION` (optional, default `false`): turns account deletion on. Only `true` (any case) turns it on.
- A custom email templates folder keeps working. If it has no `account-deletion` subject, the default subject is used.
