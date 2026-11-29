# syntax=docker/dockerfile:1
# ============================================================
# LunaTV-Box 一体化镜像：Next.js 前端(3001) + TVBox 源引擎(3002)
# 构建：docker build -t lunatv-box .
# 运行：docker run -d -p 3001:3001 -v $(pwd)/data:/data lunatv-box
# ============================================================

# ---- 1. 依赖 ----
FROM node:24-bookworm-slim AS deps
RUN npm install -g pnpm@10.14.0
WORKDIR /app/web
COPY web/package.json web/pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile

# ---- 2. 构建 ----
FROM node:24-bookworm-slim AS builder
RUN npm install -g pnpm@10.14.0
WORKDIR /app/web
COPY --from=deps /app/web/node_modules ./node_modules
COPY web/ ./
# NEXT_PUBLIC_* 会被内联进前端产物，必须在 build 阶段给
ARG NEXT_PUBLIC_STORAGE_TYPE=sqlite
ARG NEXT_PUBLIC_SITE_NAME=LunaTV
ENV NEXT_PUBLIC_STORAGE_TYPE=${NEXT_PUBLIC_STORAGE_TYPE} \
    NEXT_PUBLIC_SITE_NAME=${NEXT_PUBLIC_SITE_NAME} \
    NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1
RUN pnpm run build

# ---- 3. 运行 ----
FROM node:24-bookworm-slim AS runner
# JVM/Python 是 TVBox 源引擎跑 jar / py 爬虫所需的运行时；只用 http 源可以不装
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      ca-certificates curl openjdk-17-jre-headless python3 \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
ENV NODE_ENV=production \
    PORT=3001 \
    HOSTNAME=0.0.0.0 \
    DOCKER_ENV=true \
    NEXT_TELEMETRY_DISABLED=1 \
    TVBOX_DATA_DIR=/data \
    TVBOX_PORT=3002 \
    TVBOX_ENGINE_URL=http://127.0.0.1:3002

COPY --from=builder /app/web/.next/standalone ./
COPY --from=builder /app/web/.next/static ./.next/static
COPY --from=builder /app/web/public ./public
COPY --from=builder /app/web/scripts ./scripts
COPY --from=builder /app/web/start.js ./start.js
COPY engine ./engine
COPY docker/entrypoint.sh /entrypoint.sh

RUN chmod +x /entrypoint.sh && mkdir -p /data /dist
VOLUME ["/data"]
EXPOSE 3001 3002
ENTRYPOINT ["/entrypoint.sh"]
