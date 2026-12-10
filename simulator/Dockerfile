# Timer simulator. No runtime dependencies (built-in fetch only), so the runtime image has no
# install and no build step: Node 24 runs the TypeScript sources directly (native type
# stripping). Only the test image installs the (dev) dependencies, to typecheck.
# node:24-alpine is multi-arch (amd64 + arm64).
FROM node:24-alpine AS base
WORKDIR /sim
COPY package.json ./
COPY src ./src

# Test image (compose service `simulator-tests`): the locked dev dependencies (TypeScript,
# @types/node), then typecheck and unit tests, the same as `pnpm typecheck && pnpm test` on a
# host.
FROM node:24-alpine AS test
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
WORKDIR /sim
RUN corepack enable
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY tsconfig.json ./
COPY src ./src
COPY test ./test
CMD ["sh", "-c", "pnpm typecheck && pnpm test"]

# Runtime image (default target: last stage). No dependencies at all.
FROM base AS runtime
ENV NODE_ENV=production
USER node
CMD ["node", "src/main.ts"]
