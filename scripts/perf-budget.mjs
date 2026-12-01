#!/usr/bin/env node
/**
 * 性能预算回归（本地或 CI 均可跑）：
 *   node scripts/perf-budget.mjs                       # 打本机 127.0.0.1:3002
 *   node scripts/perf-budget.mjs --engine=http://host:port --strict
 *   node scripts/perf-budget.mjs --json                # 只输出 JSON，便于 CI 归档
 *
 * 预算（毫秒）可用环境变量覆盖：
 *   BUDGET_HEALTH / BUDGET_SITES / BUDGET_STATS / BUDGET_HOME / BUDGET_SEARCH
 * 任一请求超预算即返回码 1（--strict 时连请求失败也算失败，否则只警告）。
 */

const args = process.argv.slice(2);
const getArg = (name, fallback) => {
  const hit = args.find((a) => a.startsWith('--' + name + '='));
  return hit ? hit.split('=').slice(1).join('=') : fallback;
};
const ENGINE = getArg('engine', process.env.PERF_ENGINE || 'http://127.0.0.1:3002');
const JSON_ONLY = args.includes('--json');
const STRICT = args.includes('--strict');
const HOME_SITE = getArg('site', process.env.PERF_SITE || '');

const budget = (envKey, def) => Number(process.env[envKey] || def);
const BUDGETS = {
  health: budget('BUDGET_HEALTH', 400),
  sites: budget('BUDGET_SITES', 1500),
  stats: budget('BUDGET_STATS', 1200),
  rank: budget('BUDGET_RANK', 800),
  home: budget('BUDGET_HOME', 6000),
  search: budget('BUDGET_SEARCH', 15000),
};

async function timed(label, url, budgetMs, opts = {}) {
  const t0 = process.hrtime.bigint();
  let status = 0;
  let bodyBytes = 0;
  let ok = false;
  let error = '';
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(budgetMs * 6), ...opts });
    status = res.status;
    const text = await res.text();
    bodyBytes = text.length;
    ok = res.ok;
    if (!res.ok) error = text.slice(0, 160);
  } catch (e) {
    error = e.name === 'TimeoutError' ? 'timeout' : String(e.message || e);
  }
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  const overBudget = ms > budgetMs;
  return { label, url, ms: Math.round(ms), budgetMs, status, ok, bodyBytes, overBudget, error };
}

async function main() {
  const rows = [];
  rows.push(await timed('health', ENGINE + '/health', BUDGETS.health));
  rows.push(await timed('sites?enabled=1', ENGINE + '/sites?enabled=1', BUDGETS.sites));
  rows.push(await timed('stats/overview', ENGINE + '/stats/overview?days=7', BUDGETS.stats));
  rows.push(await timed('lines/rank', ENGINE + '/lines/rank', BUDGETS.rank));

  // 冷/热两发：第一发允许慢，第二发必须命中缓存
  if (HOME_SITE) {
    const first = await timed('home (cold)', ENGINE + '/home?site=' + encodeURIComponent(HOME_SITE), BUDGETS.home);
    rows.push(first);
    if (first.ok) {
      rows.push(await timed('home (cached)', ENGINE + '/home?site=' + encodeURIComponent(HOME_SITE) + '&nocache=0', Math.min(BUDGETS.home, 1500)));
    }
  }
  const q = encodeURIComponent(process.env.PERF_QUERY || '测试');
  rows.push(await timed('search?wd=' + q, ENGINE + '/search?wd=' + q, BUDGETS.search));

  // 4xx 视为「接口可达但没有数据」（CI 用空库跑，home/search 可能没源），只算跳过；
  // 连接失败（status 0）与 5xx 才是故障，--strict 下同样计入失败。
  const violations = rows.filter(
    (r) => r.overBudget || r.status === 0 || r.status >= 500 || (!r.ok && STRICT && !(r.status >= 400 && r.status < 500))
  );

  if (JSON_ONLY) {
    console.log(JSON.stringify({ engine: ENGINE, budgets: BUDGETS, rows, violations: violations.length }, null, 2));
  } else {
    console.log('engine: ' + ENGINE);
    console.log('endpoint'.padEnd(24) + 'ms'.padStart(8) + '  budget'.padStart(10) + '  status  result');
    for (const r of rows) {
      const verdict = r.overBudget
        ? 'OVER BUDGET'
        : r.ok
        ? 'ok'
        : r.status >= 400 && r.status < 500
        ? 'skip(' + r.status + ')'
        : 'fail' + (r.error ? ' (' + r.error.slice(0, 40) + ')' : '');
      console.log(
        r.label.padEnd(24) +
          String(r.ms).padStart(8) +
          String(r.budgetMs).padStart(10) +
          String(r.status || '-').padStart(8) +
          '  ' + verdict
      );
    }
    if (violations.length > 0) {
      console.error('\n✗ ' + violations.length + ' 项超出性能预算：' + violations.map((v) => v.label).join(', '));
    } else {
      console.log('\n✓ 全部在预算内');
    }
  }
  process.exit(violations.length > 0 ? 1 : 0);
}

main().catch((e) => {
  console.error('perf-budget crashed:', e);
  process.exit(2);
});
