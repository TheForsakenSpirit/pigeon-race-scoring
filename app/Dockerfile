FROM node:24-alpine

ENV NODE_ENV=production \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0

WORKDIR /app

RUN corepack enable

COPY package.json pnpm-lock.yaml ./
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
