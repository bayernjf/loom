# Build from repository root so backend-ts/package-lock.json is the single source:
#   docker build -f backend-ts/Dockerfile -t loom-backend-ts:local .
FROM node:22-slim AS deps
WORKDIR /app
COPY backend-ts/package.json backend-ts/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

FROM node:22-slim
ENV NODE_ENV=production \
    LOOM_HOST=0.0.0.0 \
    PORT=8000
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY backend-ts/package.json backend-ts/tsconfig.json ./
COPY backend-ts/src ./src
COPY backend-ts/migrations ./migrations
USER node
EXPOSE 8000
HEALTHCHECK --interval=10s --timeout=3s --retries=10 \
  CMD node -e "require('http').get('http://127.0.0.1:8000/healthz',r=>process.exit(r.statusCode===200?0:1)).on('error',()=>process.exit(1))"
CMD ["./node_modules/.bin/tsx", "src/server.ts"]
