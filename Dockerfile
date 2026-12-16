# Stage 1: Install dependencies and build client + server bundles
FROM node:24-alpine AS builder

WORKDIR /app

# Install all dependencies (including devDependencies needed for build)
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

# Copy project source and configuration
COPY . .

# Build frontend (dist/), Express server (server.mjs), and standalone migration runner (migrate.mjs)
RUN npm run build && npm run build:server && npm run build:migrate


# Stage 2: Production runtime image
FROM node:24-alpine AS runner

WORKDIR /app

ENV NODE_ENV=production
ENV PORT=3000

# Install only production dependencies (includes drizzle-kit, pg, express, firebase-admin, openai)
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force

# Copy built artifacts, Drizzle schema, and SQL migrations (for safe automatic DB migration on startup)
COPY --from=builder --chown=node:node /app/dist ./dist
COPY --from=builder --chown=node:node /app/server.mjs ./server.mjs
COPY --from=builder --chown=node:node /app/migrate.mjs ./migrate.mjs
COPY --from=builder --chown=node:node /app/src/db/schema.ts ./src/db/schema.ts
COPY --from=builder --chown=node:node /app/src/db/drizzle.config.ts ./src/db/drizzle.config.ts
COPY --from=builder --chown=node:node /app/src/db/migrations ./src/db/migrations
COPY --chown=node:node docker-entrypoint.sh ./docker-entrypoint.sh

RUN chmod +x ./docker-entrypoint.sh && chown node:node /app

USER node

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

ENTRYPOINT ["./docker-entrypoint.sh"]
