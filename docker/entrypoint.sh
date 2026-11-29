#!/bin/sh
# LunaTV-Box 容器入口：先拉起 TVBox 源引擎（3002），再拉起 Next.js（3001）。
# 两者同容器是为了「一条命令就能用」；需要独立扩缩容时可拆成两个服务。
set -eu

DATA_DIR="${TVBOX_DATA_DIR:-/data}"
ENGINE_PORT="${TVBOX_PORT:-3002}"
mkdir -p "$DATA_DIR"

echo "[entrypoint] data dir: $DATA_DIR"

node /app/engine/src/main.js &
ENGINE_PID=$!

# 等引擎就绪（最多 60s），失败也继续，让 /health 暴露问题而不是卡住容器
i=0
while [ "$i" -lt 60 ]; do
  if curl -fsS "http://127.0.0.1:${ENGINE_PORT}/health" >/dev/null 2>&1; then
    echo "[entrypoint] engine ready on :${ENGINE_PORT}"
    break
  fi
  if ! kill -0 "$ENGINE_PID" 2>/dev/null; then
    echo "[entrypoint] engine exited early; check logs above" >&2
    break
  fi
  i=$((i + 1))
  sleep 1
done

node /app/start.js &
WEB_PID=$!

forward() {
  kill "$WEB_PID" "$ENGINE_PID" 2>/dev/null || true
}
trap forward TERM INT

# 任一进程退出就收尾，交给 compose 的 restart 策略
wait "$WEB_PID"
STATUS=$?
forward
wait "$ENGINE_PID" 2>/dev/null || true
exit "$STATUS"
