FROM node:24-alpine AS base
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
ENV ELECTRON_SKIP_BINARY_DOWNLOAD=1
RUN npm install -g pnpm@12.29.0

FROM base AS builder
WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY scripts/check-pnpm.mjs scripts/check-pnpm.mjs
COPY packages/shared/package.json packages/shared/package.json
COPY packages/site-specs/package.json packages/site-specs/package.json
COPY packages/core/package.json packages/core/package.json
COPY packages/capture-engine/package.json packages/capture-engine/package.json
COPY packages/clip-engine/package.json packages/clip-engine/package.json
COPY apps/server/package.json apps/server/package.json
COPY apps/cloud-runner/package.json apps/cloud-runner/package.json
COPY apps/desktop/package.json apps/desktop/package.json

RUN pnpm install --frozen-lockfile --ignore-scripts --filter @clipopo/server...

COPY packages/shared packages/shared
COPY packages/site-specs packages/site-specs
COPY packages/core packages/core
COPY packages/clip-engine packages/clip-engine
COPY apps/server apps/server

RUN pnpm --filter @clipopo/server... build
RUN pnpm --filter @clipopo/server deploy --prod --legacy /app/deploy \
  && cp -r apps/server/drizzle /app/deploy/drizzle \
  && test -f /app/deploy/dist/index.js

FROM node:24-alpine AS runner
WORKDIR /app

RUN mkdir -p /app/data/blobs && chown -R node:node /app
COPY --from=builder --chown=node:node /app/deploy /app

ENV NODE_ENV=production
ENV CLIPOPO_SERVER_HOST=0.0.0.0
ENV CLIPOPO_SERVER_PORT=8788
ENV BLOB_LOCAL_DIR=/app/data/blobs

USER node
EXPOSE 8788

HEALTHCHECK --interval=15s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.CLIPOPO_SERVER_PORT || 8788) + '/ready').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "dist/index.js"]
