# syntax=docker/dockerfile:1.7
# ---- builder ------------------------------------------------------------
# Compiles api_v2 into apps/api_v2/dist, using the full monorepo as context:
#   docker build -f apps/api_v2/Dockerfile .
# Same shape as apps/api/Dockerfile; the comments there explain the pnpm
# cache mount and the hoisted prod-deps install in more detail.
FROM node:24.22-alpine3.23@sha256:9b69af715c7f9d038150b54ccccbaeffa9064bbc93e2904c29591ca097316af1 AS builder

# Corepack must run as root — it writes to /usr/local/bin.
RUN corepack enable && corepack prepare pnpm@11.6.0 --activate

# Explicit UID/GID so the cache-mount uid=/gid= options below match the user.
RUN addgroup -S -g 1001 app && adduser -S -u 1001 -G app app

WORKDIR /app
RUN chown app:app /app
USER app

COPY --chown=app:app package.json pnpm-lock.yaml pnpm-workspace.yaml nx.json tsconfig.base.json ./
COPY --chown=app:app patches/ ./patches/

# Per-workspace manifests pnpm needs to resolve the graph for api_v2.
# content is only a devDependency (scripts/build-seed-data.ts); the runtime
# reads the committed src/seed-data/estate.json instead. The root
# package.json also pins it (workspace:*).
COPY --chown=app:app apps/api_v2/package.json apps/api_v2/
COPY --chown=app:app packages/content/package.json packages/content/
COPY --chown=app:app packages/govbbmarkd/package.json packages/govbbmarkd/

# Full install, devDependencies included: nx and TypeScript are root devDeps.
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store,uid=1001,gid=1001 \
    pnpm install --store-dir=/pnpm/store --frozen-lockfile --ignore-scripts \
      --filter @govtech-bb/api-v2... --filter @govtech-bb/modular-forms-monorepo

COPY --chown=app:app apps/api_v2/ apps/api_v2/
COPY --chown=app:app packages/govbbmarkd/ packages/govbbmarkd/
# api v1's form recipes, which the build copies to dist/form-recipes for
# import-forms (#3212).
COPY --chown=app:app apps/api/src/forms/form-definitions/recipes/ apps/api/src/forms/form-definitions/recipes/

# nx directly, not `pnpm exec`: pnpm's verify-deps check sees the COPY above
# as manifests newer than a cached install layer and reruns an unfiltered
# `pnpm install`, which fails on workspace packages this image leaves out.
RUN node_modules/.bin/nx build api_v2

# ---- prod-deps ----------------------------------------------------------
# Production dependencies in pnpm's default isolated layout: the packages
# live in /app/node_modules/.pnpm and apps/api_v2/node_modules links to them,
# the same layout the e2e suite boots `node dist/src/main.js` against.
#
# Not the hoisted layout apps/api uses: for api_v2 it came to 1.3GB. This is
# ~400MB, still more than api_v2 needs, for two reasons that the filter can't
# remove (`pnpm why`): the root project's prod deps (NestJS and friends) are
# always installed, and the lockfile resolves better-auth's optional peers
# (TanStack Start, React, vitest) against the workspace.
FROM builder AS prod-deps
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store,uid=1001,gid=1001 \
    rm -rf node_modules apps/api_v2/node_modules packages/*/node_modules && \
    pnpm install --store-dir=/pnpm/store --frozen-lockfile --ignore-scripts --prefer-offline --prod \
      --filter @govtech-bb/api-v2...

# ---- runner -------------------------------------------------------------
# Slim runtime image: plain `node`, no package manager. Migrations and the
# seed run inside the app at boot (src/main.ts), so there is no separate
# migrate step.
FROM node:24.22-alpine3.23@sha256:9b69af715c7f9d038150b54ccccbaeffa9064bbc93e2904c29591ca097316af1 AS runner

# Alpine security patches ahead of the base image's rebuild cadence. The date
# busts BuildKit's layer cache; bump it when an Alpine fix must land (see
# apps/api/Dockerfile).
RUN apk upgrade --no-cache # refreshed 2026-11-18

# npm, corepack and node's OpenSSL headers are unused here and flagged by
# AWS Inspector (see apps/api/Dockerfile).
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx \
           /usr/local/lib/node_modules/corepack /usr/local/bin/corepack \
           /usr/local/include/node

# No container should run as root (CIS Docker Benchmark, #15).
RUN addgroup -S -g 1001 app && adduser -S -u 1001 -G app app

WORKDIR /app

# `script` is required for ECS Exec session logging (#217); the api-v2 service
# has enable_execute_command on.
RUN apk add --no-cache util-linux-misc

RUN chown app:app /app
USER app

# Keep the monorepo paths so apps/api_v2/node_modules' relative links still
# reach /app/node_modules/.pnpm. No RDS CA bundle baked in: the task
# definition passes the PEM in DB_SSL_CA, which src/db.ts hands to pg.
COPY --from=prod-deps --chown=app:app /app/node_modules/ ./node_modules/
COPY --from=prod-deps --chown=app:app /app/apps/api_v2/node_modules/ ./apps/api_v2/node_modules/
# govbbmarkd exports erasable TypeScript; Node 24 loads it through the workspace link.
COPY --from=prod-deps --chown=app:app /app/packages/govbbmarkd/package.json ./packages/govbbmarkd/
COPY --from=prod-deps --chown=app:app /app/packages/govbbmarkd/src/ ./packages/govbbmarkd/src/
COPY --from=prod-deps --chown=app:app /app/packages/govbbmarkd/node_modules/ ./packages/govbbmarkd/node_modules/
COPY --from=builder --chown=app:app /app/apps/api_v2/dist/ ./apps/api_v2/dist/
# The compiled output is CommonJS; api_v2's package.json (no "type") keeps it so.
COPY --from=builder --chown=app:app /app/apps/api_v2/package.json ./apps/api_v2/

WORKDIR /app/apps/api_v2
ENV NODE_ENV=production
EXPOSE 3020

CMD ["node", "dist/src/main.js"]
