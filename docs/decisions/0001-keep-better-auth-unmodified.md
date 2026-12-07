# 0001: Keep Better Auth unmodified

Status: Accepted. Source: README "Why this project" and "Development notes".

## Decision

Use Better Auth as a dependency without patches or forks. All customization lives in the integration layer: the
config object, hooks and callbacks in `src/auth.ts`, the Hono routes and middleware, and the email layer.

## Why

Better Auth ships often (1.7.14 to 1.7.29 between two releases of this project). Without patches, an upgrade is a
dependency bump plus a review of the release notes, with no merge work.

## Rejected alternative

Patching or vendoring Better Auth to change its behavior directly. It gives more control, but every upgrade would
need the patches re-applied and re-tested.

## Consequences

- A behavior that Better Auth does not expose through config, hooks or plugins needs a wrapper or an upstream
  change, not a patch.
- Each Better Auth upgrade needs a check of the release notes against `src/auth.ts` and the schema, recorded in
  `docs/releases/`.
