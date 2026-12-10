# Multi-arch base (amd64 + arm64). Node 24 runs the TypeScript sources directly
# (native type stripping), so there is no build step in any stage.
FROM node:24-alpine AS base
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml ./

# Test image: dev dependencies + all sources. Runs typecheck, unit tests and the e2e
# suite against the running app (compose service `app-tests`, BASE_URL=http://app:3000).
FROM base AS test
RUN pnpm install --frozen-lockfile
COPY . .
CMD ["sh", "-c", "pnpm typecheck && pnpm test && pnpm test:e2e"]

# Runtime image (default target: last stage). Production dependencies only.
FROM base AS runtime
ENV NODE_ENV=production
RUN pnpm install --prod --frozen-lockfile && pnpm store prune
COPY src ./src
# Committed SQL migrations, applied by `node src/db/migrate.ts` (the compose `migrate`
# service). It resolves them relative to itself: /app/src/db/migrate.ts -> /app/drizzle.
COPY drizzle ./drizzle
USER node
EXPOSE 3000
# One image for every Node process: the server (default), the migrator and the seed, which
# compose runs by overriding the command (`node src/db/migrate.ts`, `node src/db/seed.ts`).
CMD ["node", "src/server.ts"]
