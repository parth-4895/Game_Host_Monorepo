FROM node:24-bookworm-slim AS base
WORKDIR /app
RUN npm install --global pnpm@11.6.0
COPY . .
ENV NODE_ENV=production

# Author/registry conformance checks: no secrets, no network at execution time.
FROM base AS validator
RUN pnpm install --frozen-lockfile --ignore-scripts
USER node
ENTRYPOINT ["node", "packages/dev-kit/src/cli.js"]

# One process per container, many room contexts per process. No game builds here.
FROM base AS worker
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 make g++ \
 && pnpm install --prod --frozen-lockfile --filter game-server... \
 && apt-get purge -y --auto-remove python3 make g++ \
 && rm -rf /var/lib/apt/lists/*
USER node
ENV NODE_OPTIONS=--no-node-snapshot
CMD ["node", "apps/game-server/src/workers/workerMain.js"]
