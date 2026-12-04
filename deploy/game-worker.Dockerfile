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
RUN pnpm install --prod --frozen-lockfile --ignore-scripts --filter game-server...
USER node
CMD ["node", "apps/game-server/src/workers/workerMain.js"]
