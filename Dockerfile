# The Vyron production image: one container that runs the API and serves the web app.
#
#   docker build -t vyron .
#   docker run --env-file .env.production -p 4000:4000 vyron
#
# The same image runs the command-line tools:
#   docker run --env-file .env.production vyron node backend/dist/cli/status.js
#
# See docs/DEPLOYMENT.md for the settings it needs.

# ---- base: Node and pnpm --------------------------------------------------------
FROM node:22-bookworm-slim AS base
ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
RUN corepack enable
WORKDIR /app

# ---- build: compile the web app and bundle the server -----------------------------
FROM base AS build
# Manifests first, so dependencies are only reinstalled when they change.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY backend/package.json backend/
COPY frontend/package.json frontend/
COPY shared/package.json shared/
RUN pnpm install --frozen-lockfile

COPY tsconfig.base.json ./
COPY shared shared
COPY backend backend
COPY frontend frontend
RUN pnpm build

# ---- runtime: only what the running server needs ----------------------------------
FROM base AS runtime
ENV NODE_ENV=production

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY backend/package.json backend/
COPY frontend/package.json frontend/
COPY shared/package.json shared/
# Production dependencies of the server only: no build tools, no test tools.
RUN pnpm install --frozen-lockfile --prod --filter @vyron/backend...

COPY --from=build /app/backend/dist backend/dist
COPY backend/migrations backend/migrations
COPY --from=build /app/frontend/dist frontend/dist

# Backups written to local disk go here. Mount a volume on it to keep them.
RUN mkdir -p /app/data/storage && chown -R node:node /app/data
USER node

EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.API_PORT || 4000) + '/healthz').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"

CMD ["node", "backend/dist/server.js"]
