##############################
# ---------- Base ---------- #
##############################
FROM oven/bun:1.4.5 AS base

WORKDIR /app

# Copy package files
COPY package.json bun.lock ./

# Install dependencies (includes drizzle-kit, used for DB migrations)
RUN bun install --frozen-lockfile

##############################
# --------- Builder -------- #
##############################
FROM base AS builder

# Copy source code
COPY . .

# Build the application
RUN bun run build

##############################
# --------- Runner --------- #
# Single image: serves the app by default, and can also push the schema
# to the database (`push`) via the entrypoint.
##############################
FROM base AS runner

WORKDIR /app

ENV NODE_ENV=production

# Built application bundle
COPY --from=builder /app/dist ./dist

# Email templates (Handlebars): the built-in defaults live in /app/templates/email. To use another
# design, mount your own folder and set EMAIL_TEMPLATES_DIR to its path inside the container
# (see README, "Use your own email templates").
COPY templates ./templates

# Files `push` needs: drizzle-kit config and schema. node_modules (incl.
# drizzle-kit) come from the base stage.
COPY drizzle.config.ts ./
COPY src/db/schema.ts ./src/db/schema.ts

# Entrypoint dispatches between: app (default) | push
COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod +x /usr/local/bin/docker-entrypoint.sh

# Use non-root user
USER bun

# Expose port
EXPOSE 8558

# Default: start the app. Override the command with `push`.
ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["app"]
