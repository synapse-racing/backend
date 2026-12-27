# Builds each workspace app into its own runnable image.
#
#   docker build --build-arg APP=api --tag synapse-api .
#   docker build --build-arg APP=core-api --tag synapse-core-api .
#   docker build --build-arg APP=multiplayer --tag synapse-multiplayer .

ARG APP=api

FROM node:24-alpine AS base

ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
RUN corepack enable
WORKDIR /app

FROM base AS dependencies

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY prisma ./prisma
COPY apps ./apps
COPY libs ./libs
RUN pnpm install --frozen-lockfile

FROM dependencies AS build
ARG APP=api

COPY . .
# Copy the prisma CLI and generated client into the service bundle. The
# generated .prisma/client lives inside the workspace virtual store and
# pnpm deploy re-installs from the registry without it.
RUN pnpm prisma:generate && pnpm build \
  && pnpm --filter "@synapse/${APP}" deploy --legacy /out \
  && src="$(find node_modules/.pnpm -maxdepth 4 -path '*/@prisma+client@*/node_modules/.prisma/client' -type d | head -n 1)" \
  && test -n "$src" \
  && mkdir -p /out/node_modules/.prisma \
  && cp -a "$src" /out/node_modules/.prisma/client \
  && for dir in /out/node_modules/.pnpm/@prisma+client@*/node_modules; do \
       rm -rf "$dir/.prisma/client" && mkdir -p "$dir/.prisma" && cp -a "$src" "$dir/.prisma/client"; \
     done \
  && node -e "const { createRequire } = require('node:module'); const r = createRequire('/out/node_modules/@synapse/database/package.json'); const c = r('@prisma/client'); if (!c.TrainingStatus) process.exit(1);"

FROM node:24-alpine AS runtime
ARG APP=api

RUN apk add --no-cache dumb-init
WORKDIR /app
ENV NODE_ENV=production

COPY --from=build --chown=node:node /out /app
COPY --from=build --chown=node:node /app/prisma ./prisma
COPY --chown=node:node docker-entrypoint.sh ./docker-entrypoint.sh
COPY --chown=node:node docker/healthcheck.js ./docker/healthcheck.js

# Per-app defaults: service name, port and readiness path for the healthcheck.
RUN set -eu; \
    printf 'APP_NAME=%s\n' "$APP" > /usr/local/share/synapse-app.env; \
    case "$APP" in \
      multiplayer) \
        printf 'HEALTH_PORT_DEFAULT=3002\n' >> /usr/local/share/synapse-app.env; \
        printf "HEALTH_PATH_DEFAULT='/socket.io/?EIO=4&transport=polling'\n" >> /usr/local/share/synapse-app.env; \
        ;; \
      core-api) \
        printf 'HEALTH_PORT_DEFAULT=3001\n' >> /usr/local/share/synapse-app.env; \
        ;; \
      *) \
        printf 'HEALTH_PORT_DEFAULT=3000\n' >> /usr/local/share/synapse-app.env; \
        ;; \
    esac

RUN install -d -m 0700 -o node -g node /app/data
ENV AUTH_SQLITE_PATH=/app/data/auth.sqlite
USER node

HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=5 \
  CMD sh -c '. /usr/local/share/synapse-app.env && exec node /app/docker/healthcheck.js'

ENTRYPOINT ["dumb-init", "--", "sh", "./docker-entrypoint.sh"]
