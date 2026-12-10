# Timer simulator. No runtime dependencies (built-in fetch only), so there is no install and no
# build step: Node 24 runs the TypeScript sources directly (native type stripping).
# node:24-alpine is multi-arch (amd64 + arm64).
FROM node:24-alpine

ENV NODE_ENV=production

WORKDIR /sim

COPY package.json ./
COPY src ./src

USER node

CMD ["node", "src/main.ts"]
