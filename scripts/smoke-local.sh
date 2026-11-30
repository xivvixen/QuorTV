#!/usr/bin/env bash
# smoke-local.sh —— QuorTV 本地冒烟（引擎 + Web API + 线路统计 + 详情缓存）
#
# 用法：
#   ./scripts/smoke-local.sh
# 环境变量：
#   BASE=http://127.0.0.1:3001    Web 地址
#   ENGINE=http://127.0.0.1:3002  引擎地址
#   USERNAME=admin  PASSWORD=<部署口令>
#   SITE=<线路 key>  可选，默认取 /api/tvbox/sites 里 probe.ok 的第一条
set -uo pipefail

BASE="${BASE:-http://127.0.0.1:3001}"
ENGINE="${ENGINE:-http://127.0.0.1:3002}"
USERNAME="${USERNAME:-admin}"
PASSWORD="${PASSWORD:-}"
COOKIE_JAR="$(mktemp)"
FAIL=0

pass() { printf '\033[32mPASS\033[0m %s\n' "$1"; }
fail() { printf '\033[31mFAIL\033[0m %s\n' "$1"; FAIL=$((FAIL+1)); }

echo "== 1. 引擎健康 =="
H=$(curl -s --max-time 8 "$ENGINE/health")
echo "$H" | grep -q '"ok":true' && pass "engine /health" || fail "engine /health: $H"

echo "== 2. Web 配置 =="
CFG=$(curl -s --max-time 8 "$BASE/api/server-config")
echo "$CFG" | grep -q '"SiteName"' && pass "web /api/server-config ($CFG)" || fail "web /api/server-config: $CFG"

echo "== 3. 登录 =="
if [ -n "$PASSWORD" ]; then
  LOGIN=$(curl -s --max-time 8 -c "$COOKIE_JAR" -X POST "$BASE/api/login" \
    -H 'Content-Type: application/json' \
    -d "{\"username\":\"$USERNAME\",\"password\":\"$PASSWORD\"}")
  echo "$LOGIN" | grep -q '"ok":true' && pass "login" || fail "login: $LOGIN"
else
  echo "SKIP 未提供 PASSWORD"
fi

AUTH=(-b "$COOKIE_JAR")

echo "== 4. 线路清单 =="
SITES=$(curl -s --max-time 20 "${AUTH[@]}" "$BASE/api/tvbox/sites?enabled=1")
COUNT=$(printf '%s' "$SITES" | grep -o '"key"' | wc -l)
[ "$COUNT" -gt 0 ] && pass "sites=$COUNT" || fail "sites 为空"

SITE="${SITE:-$(printf '%s' "$SITES" | python3 -c 'import json,sys
try:
    d=json.load(sys.stdin)
except Exception:
    print(""); raise SystemExit
items=d.get("data") or []
for it in items:
    if (it.get("probe") or {}).get("ok"):
        print(it["key"]); break
')}"
[ -n "$SITE" ] && pass "选中线路 $SITE" || fail "找不到可用线路"

echo "== 5. 线路排行接口 =="
RANK=$(curl -s --max-time 8 "${AUTH[@]}" "$BASE/api/tvbox/lines/rank")
echo "$RANK" | grep -q '"lines"' && pass "lines/rank" || fail "lines/rank: $RANK"

echo "== 6. 记录一次线路结果（写路径） =="
REC=$(curl -s --max-time 8 "${AUTH[@]}" -X POST "$BASE/api/tvbox/lines/record" \
  -H 'Content-Type: application/json' -d '{"site":"'"$SITE"'","ok":true,"ms":120,"plays":1}')
echo "$REC" | grep -q '"ok":true' && pass "lines/record" || fail "lines/record: $REC"

echo "== 7. 详情缓存（第二次应明显更快） =="
if [ -n "$SITE" ]; then
  T0=$(date +%s%3N)
  D1=$(curl -s --max-time 40 "${AUTH[@]}" "$BASE/api/tvbox/home?site=$SITE")
  T1=$(date +%s%3N)
  D2=$(curl -s --max-time 40 "${AUTH[@]}" "$BASE/api/tvbox/home?site=$SITE")
  T2=$(date +%s%3N)
  FIRST=$((T1-T0)); SECOND=$((T2-T1))
  echo "   首次 ${FIRST}ms / 二次 ${SECOND}ms"
  [ "$SECOND" -lt "$FIRST" ] && pass "home 缓存生效" || echo "WARN 二次未更快（可能首次已命中缓存）"
fi

echo
if [ "$FAIL" -eq 0 ]; then
  printf '\033[32m全部通过\033[0m\n'
else
  printf '\033[31m失败 %d 项\033[0m\n' "$FAIL"
fi
rm -f "$COOKIE_JAR"
exit $([ "$FAIL" -eq 0 ] && echo 0 || echo 1)
