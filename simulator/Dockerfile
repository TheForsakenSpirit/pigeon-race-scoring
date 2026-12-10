# Timer simulator. No runtime dependencies (built-in fetch only), so there is no install and no
# build step: Node 24 runs the TypeScript sources directly (native type stripping).
# node:24-alpine is multi-arch (amd64 + arm64).
FROM node:24-alpine AS base
WORKDIR /sim
COPY package.json ./
COPY src ./src

# Unit tests (compose service `simulator-tests`). Node's test runner needs no dependencies.
FROM base AS test
COPY test ./test
CMD ["node", "--test", "test/**/*.test.ts"]

# Runtime image (default target: last stage).
FROM base AS runtime
ENV NODE_ENV=production
USER node
CMD ["node", "src/main.ts"]
