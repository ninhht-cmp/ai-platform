# Multi-stage build — keeps final image lean
FROM node:20-alpine AS base
RUN npm install -g pnpm@8

# ─── Dependencies ─────────────────────────────────────────────────────────────
FROM base AS deps
WORKDIR /app
COPY pnpm-workspace.yaml package.json turbo.json tsconfig.base.json ./
COPY packages/@platform/types/package.json ./packages/@platform/types/
COPY packages/@platform/config/package.json ./packages/@platform/config/
COPY packages/@platform/queue/package.json ./packages/@platform/queue/
COPY packages/@platform/slack-client/package.json ./packages/@platform/slack-client/
COPY apps/event-gateway/package.json ./apps/event-gateway/
RUN pnpm install --frozen-lockfile

# ─── Build ────────────────────────────────────────────────────────────────────
FROM deps AS builder
WORKDIR /app
COPY packages/ ./packages/
COPY apps/event-gateway/ ./apps/event-gateway/
RUN pnpm turbo build --filter=event-gateway...

# ─── Runtime ──────────────────────────────────────────────────────────────────
FROM node:20-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
ENV SERVICE_NAME=event-gateway

# Copy only built artifacts + production deps
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/packages/@platform/*/dist ./packages/@platform/
COPY --from=builder /app/apps/event-gateway/dist ./apps/event-gateway/dist
COPY --from=builder /app/apps/event-gateway/package.json ./apps/event-gateway/

USER node
EXPOSE 3000

HEALTHCHECK --interval=15s --timeout=5s --start-period=10s \
  CMD wget -qO- http://localhost:3000/health || exit 1

CMD ["node", "apps/event-gateway/dist/index.js"]
