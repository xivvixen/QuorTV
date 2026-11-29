# 仅构建 Web 前端（不含 TVBox 源引擎）。
# 一般部署请直接用仓库根目录的 Dockerfile / docker-compose.yml，它会同时拉起 3001 + 3002。
FROM node:24-bookworm-slim AS deps
RUN npm install -g pnpm@10.14.0
WORKDIR /app
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile

FROM node:24-bookworm-slim AS builder
RUN npm install -g pnpm@10.14.0
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
ARG NEXT_PUBLIC_STORAGE_TYPE=sqlite
ARG NEXT_PUBLIC_SITE_NAME=LunaTV
ENV NEXT_PUBLIC_STORAGE_TYPE=${NEXT_PUBLIC_STORAGE_TYPE} \
    NEXT_PUBLIC_SITE_NAME=${NEXT_PUBLIC_SITE_NAME} \
    NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1
RUN pnpm run build

FROM node:24-bookworm-slim AS runner
WORKDIR /app
ENV NODE_ENV=production HOSTNAME=0.0.0.0 PORT=3001 DOCKER_ENV=true
COPY --from=builder /app/.next/standalone ./
COPY --from=builder /app/.next/static ./.next/static
COPY --from=builder /app/public ./public
COPY --from=builder /app/scripts ./scripts
COPY --from=builder /app/start.js ./start.js
RUN mkdir -p /data
VOLUME ["/data"]
EXPOSE 3001
CMD ["node", "start.js"]
