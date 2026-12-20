/* eslint-disable @typescript-eslint/no-explicit-any, no-console */

'use client';

import {
  Activity,
  AlertTriangle,
  CheckCircle,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';

import PageLayout from '@/components/PageLayout';

interface LineRow {
  site: string;
  name?: string;
  ok?: number;
  fail?: number;
  plays?: number;
  avg_ms?: number | null;
  score?: number;
  cooling?: boolean;
  cool_until?: number | null;
  consec_fail?: number;
  usage_plays?: number;
  usage_detail_ok?: number;
  usage_detail_fail?: number;
  usage_search?: number;
}

interface Overview {
  generated_at: number;
  days: Array<{ date: string; plays: number; detail_ok: number; detail_fail: number; search: number }>;
  total: { plays: number; detail_ok: number; detail_fail: number; search: number };
  lines: LineRow[];
  cooling?: number;
  patrol?: {
    enabled: boolean;
    running: boolean;
    rounds: number;
    last_at?: number;
    last_ok?: number;
    last_fail?: number;
    interval_ms?: number;
    batch?: number;
  };
}

const fmtTime = (ts?: number | null) =>
  ts ? new Date(ts).toLocaleString('zh-CN', { hour12: false }) : '—';

const fmtPct = (v?: number) => (v == null ? '—' : (v * 100).toFixed(0) + '%');

export default function StatsPage() {
  const [data, setData] = useState<Overview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [days, setDays] = useState(7);
  const [busySite, setBusySite] = useState<string | null>(null);
  const [pruning, setPruning] = useState(false);
  const [pruneMsg, setPruneMsg] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/tvbox/stats/overview?days=' + days, {
        cache: 'no-store',
      });
      if (res.status === 401) {
        setError('登录状态失效，请重新登录');
        return;
      }
      const json = await res.json();
      if (!json?.ok) {
        setError(json?.error?.message || '统计接口不可用');
        return;
      }
      setData(json.data as Overview);
      setError(null);
    } catch (e: any) {
      setError(e?.message || '请求失败');
    } finally {
      setLoading(false);
    }
  }, [days]);

  useEffect(() => {
    load();
    const timer = setInterval(load, 30000);
    return () => clearInterval(timer);
  }, [load]);

  const resetCooldown = async (site: string) => {
    setBusySite(site);
    try {
      await fetch('/api/tvbox/lines/cooldown/reset?site=' + encodeURIComponent(site), {
        method: 'POST',
      });
      await load();
    } finally {
      setBusySite(null);
    }
  };

  const runPatrol = async () => {
    await fetch('/api/tvbox/patrol/run', { method: 'POST' });
    await load();
  };

  const pruneDeadSites = async () => {
    if (pruning) return;
    setPruning(true);
    setPruneMsg(null);
    try {
      const res = await fetch('/api/tvbox/sites/prune-dead', { method: 'POST' });
      const json = await res.json();
      if (!res.ok || !json?.ok) {
        setPruneMsg(json?.error?.message || json?.error || '清理失败（需管理员权限）');
        return;
      }
      const d = json.data || {};
      setPruneMsg(
        d.disabled > 0
          ? `已自动禁用 ${d.disabled} 条失效/熔断源（共检查 ${d.checked} 条启用源），随时可在片库源管理恢复`
          : `当前 ${d.checked ?? 0} 条启用源状态健康，无需清理`
      );
      await load();
    } catch (e: any) {
      setPruneMsg(e?.message || '请求失败');
    } finally {
      setPruning(false);
    }
  };

  const total = data?.total;
  const cooling = data?.lines?.filter((l) => l.cooling) ?? [];
  const lines = (data?.lines ?? []).slice().sort((a, b) => (b.score ?? 0) - (a.score ?? 0));

  return (
    <PageLayout>
      <div className='mx-auto max-w-6xl px-4 py-6 space-y-6'>
        <div className='flex flex-wrap items-center justify-between gap-3 pr-24'>
          <div className='flex items-center gap-2'>
            <Activity className='h-5 w-5 text-emerald-500' />
            <h1 className='text-xl font-semibold text-gray-900 dark:text-gray-100'>观看数据与线路健康</h1>
          </div>
          <div className='flex items-center gap-2'>
            <select
              value={days}
              onChange={(e) => setDays(Number(e.target.value))}
              className='rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 px-3 py-1.5 text-sm'
            >
              <option value={1}>近 1 天</option>
              <option value={7}>近 7 天</option>
              <option value={30}>近 30 天</option>
            </select>
            <button
              type='button'
              onClick={load}
              className='flex items-center gap-1 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 px-3 py-1.5 text-sm hover:bg-gray-100 dark:hover:bg-gray-700'
            >
              <RefreshCw className={'h-4 w-4 ' + (loading ? 'animate-spin' : '')} />
              刷新
            </button>
          </div>
        </div>

        {error && (
          <div className='rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-700 dark:text-amber-300'>
            {error}
          </div>
        )}

        <div className='grid grid-cols-2 gap-3 md:grid-cols-4'>
          {[
            { label: '播放次数', value: total?.plays ?? 0 },
            { label: '详情成功', value: total?.detail_ok ?? 0 },
            { label: '详情失败', value: total?.detail_fail ?? 0 },
            { label: '搜索次数', value: total?.search ?? 0 },
          ].map((c) => (
            <div key={c.label} className='rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 p-4'>
              <div className='text-xs text-gray-500 dark:text-gray-400'>{c.label}</div>
              <div className='mt-1 text-2xl font-semibold tabular-nums'>{c.value}</div>
            </div>
          ))}
        </div>

        <div className='rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 p-4'>
          <div className='flex flex-wrap items-center justify-between gap-2'>
            <div className='flex items-center gap-2 text-sm font-medium'>
              <ShieldAlert className='h-4 w-4 text-sky-500' />
              源巡检
            </div>
            <div className='flex items-center gap-2'>
              <button
                type='button'
                onClick={pruneDeadSites}
                disabled={pruning}
                className='rounded-lg border border-amber-400/60 bg-amber-500/10 px-3 py-1 text-xs text-amber-700 hover:bg-amber-500/20 disabled:opacity-50 dark:text-amber-300'
              >
                {pruning ? '清理中...' : '一键禁用失效/熔断源'}
              </button>
              <button
                type='button'
                onClick={runPatrol}
                className='rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 px-3 py-1 text-xs hover:bg-gray-100 dark:hover:bg-gray-700'
              >
                立即巡检一轮
              </button>
            </div>
          </div>
          {pruneMsg && (
            <div className='mt-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-1.5 text-xs text-emerald-700 dark:text-emerald-300'>
              {pruneMsg}
            </div>
          )}
          <div className='mt-2 grid grid-cols-2 gap-2 text-xs text-gray-700 dark:text-gray-300 md:grid-cols-5'>
            <div>状态：{data?.patrol?.enabled ? '启用' : '停用'}{data?.patrol?.running ? '（进行中）' : ''}</div>
            <div>已跑轮次：{data?.patrol?.rounds ?? 0}</div>
            <div>上轮成功：{data?.patrol?.last_ok ?? '—'}</div>
            <div>上轮失败：{data?.patrol?.last_fail ?? '—'}</div>
            <div>间隔：{Math.round((data?.patrol?.interval_ms ?? 0) / 60000)} 分钟</div>
          </div>
          <div className='mt-1 text-xs text-gray-400 dark:text-gray-500'>上次巡检：{fmtTime(data?.patrol?.last_at)}</div>
        </div>

        {cooling.length > 0 && (
          <div className='rounded-xl border border-red-500/40 bg-red-500/10 p-4'>
            <div className='flex items-center gap-2 text-sm font-medium text-red-700 dark:text-red-500 dark:text-red-400'>
              <AlertTriangle className='h-4 w-4' />
              已熔断线路（连续失败 3 次自动冷却，5–30 分钟指数退避）
            </div>
            <div className='mt-3 space-y-2'>
              {cooling.map((l) => (
                <div
                  key={l.site}
                  className='flex flex-wrap items-center justify-between gap-2 rounded-lg bg-gray-100 dark:bg-gray-800 px-3 py-2 text-xs'
                >
                  <span className='truncate'>
                    {l.name || l.site}
                    <span className='ml-2 text-gray-400 dark:text-gray-500'>连续失败 {l.consec_fail ?? 0} 次</span>
                  </span>
                  <span className='flex items-center gap-3'>
                    <span className='text-gray-500 dark:text-gray-400'>恢复于 {fmtTime(l.cool_until)}</span>
                    <button
                      type='button'
                      onClick={() => resetCooldown(l.site)}
                      disabled={busySite === l.site}
                      className='flex items-center gap-1 rounded-md border border-gray-300 dark:border-gray-600 px-2 py-1 hover:bg-gray-100 dark:hover:bg-gray-700 disabled:opacity-50'
                    >
                      <RotateCcw className='h-3 w-3' />
                      解除熔断
                    </button>
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className='rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900'>
          <div className='flex items-center justify-between border-b border-gray-200 dark:border-gray-700 px-4 py-3 text-sm font-medium'>
            <span className='whitespace-nowrap'>线路排行（成功率 45% · 取址速度 25% · 使用偏好 20% · 新鲜度 10%）</span>
            <span className='whitespace-nowrap text-xs text-gray-400 dark:text-gray-500'>共 {lines.length} 条有统计</span>
          </div>
          <div className='overflow-x-auto'>
            <table className='w-full text-xs'>
              <thead className='text-gray-500 dark:text-gray-400'>
                <tr className='[&>th]:px-3 [&>th]:py-2 [&>th]:text-left'>
                  <th>#</th>
                  <th>线路</th>
                  <th>得分</th>
                  <th>成功率</th>
                  <th>取址</th>
                  <th>播放</th>
                  <th>详情 成功/失败</th>
                  <th>状态</th>
                </tr>
              </thead>
              <tbody>
                {lines.map((l, i) => {
                  const attempts = (l.ok ?? 0) + (l.fail ?? 0);
                  const rate = attempts > 0 ? (l.ok ?? 0) / attempts : null;
                  return (
                    <tr key={l.site} className='border-t border-gray-100 dark:border-gray-800 [&>td]:px-3 [&>td]:py-2'>
                      <td className='text-gray-400 dark:text-gray-500'>{i + 1}</td>
                      <td className='max-w-[22rem] truncate' title={l.site}>
                        {l.name || l.site}
                      </td>
                      <td className='tabular-nums'>{(l.score ?? 0).toFixed(2)}</td>
                      <td className='tabular-nums'>{fmtPct(rate ?? undefined)}</td>
                      <td className='tabular-nums'>
                        {l.avg_ms ? Math.round(l.avg_ms) + 'ms' : '—'}
                      </td>
                      <td className='tabular-nums'>{l.usage_plays ?? 0}</td>
                      <td className='tabular-nums'>
                        {l.usage_detail_ok ?? 0} / {l.usage_detail_fail ?? 0}
                      </td>
                      <td>
                        {l.cooling ? (
                          <span className='text-red-500 dark:text-red-400'>熔断中</span>
                        ) : (
                          <span className='flex items-center gap-1 text-emerald-600 dark:text-emerald-400'>
                            <CheckCircle className='h-3 w-3' />
                            正常
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
                {lines.length === 0 && (
                  <tr>
                    <td colSpan={8} className='px-3 py-6 text-center text-gray-400 dark:text-gray-500'>
                      还没有统计数据，先播几部再看
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>

        <div className='text-xs text-gray-400 dark:text-gray-500'>
          数据来自本机引擎 /stats/overview（30 秒自动刷新）。播放/详情/搜索计数保留最近 30 天。
        </div>
      </div>
    </PageLayout>
  );
}
