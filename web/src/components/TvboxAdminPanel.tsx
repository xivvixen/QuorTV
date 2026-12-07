/* eslint-disable @typescript-eslint/no-explicit-any, @next/next/no-img-element */
'use client';

import {
  Activity,
  CheckCircle,
  ChevronRight,
  Cloud,
  Download,
  FileArchive,
  FolderGit2,
  Globe,
  Laptop,
  Loader2,
  Power,
  Radio,
  RefreshCw,
  Trash2,
  Upload,
  XCircle,
} from 'lucide-react';
import React, { useCallback, useEffect, useState } from 'react';

interface RepoItem {
  id: string;
  name: string;
  kind: 'single' | 'multi' | 'warehouse' | 'local' | 'live';
  source_url: string;
  parent_id: string;
  enabled: boolean;
  site_count: number;
  enabled_count: number;
  children?: RepoItem[];
}

interface SiteItem {
  key: string;
  repo_id: string;
  repo_name?: string;
  name: string;
  type: string;
  api: string;
  enabled: number;
  probe?: { ok?: boolean; latency_ms?: number; cats?: number; error?: string; at?: string };
}

interface PanProvider {
  id: string;
  name: string;
  qr?: boolean;
  qr_supported?: boolean;
  manual_supported?: boolean;
  logged_in: boolean;
  updated_at: number;
}

interface LiveItem {
  id: string;
  repo_id: string;
  repo_name?: string;
  name: string;
  url: string;
  enabled: number;
  probe?: {
    ok?: boolean;
    total_raw?: number;
    tested?: number;
    alive_count?: number;
    avg_latency_ms?: number;
    min_latency_ms?: number;
    error?: string;
    at?: string;
  };
}

export default function TvboxAdminPanel() {
  const [repos, setRepos] = useState<RepoItem[]>([]);
  const [selectedRepoId, setSelectedRepoId] = useState<string>('');
  const [sites, setSites] = useState<SiteItem[]>([]);
  const [providers, setProviders] = useState<PanProvider[]>([]);
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string>('');
  const [errorMsg, setErrorMsg] = useState<string>('');

  // 导入表单
  const [importUrl, setImportUrl] = useState('');
  const [importName, setImportName] = useState('');
  const [expandFirst, setExpandFirst] = useState(true);
  const [localPath, setLocalPath] = useState('');
  const [localName, setLocalName] = useState('');

  // 探测状态
  const [autoDisable, setAutoDisable] = useState(true);
  const [onlyEnabledProbe, setOnlyEnabledProbe] = useState(true);
  const [probing, setProbing] = useState(false);
  const [probeSummary, setProbeSummary] = useState<string>('');
  const [deepProbeJob, setDeepProbeJob] = useState<{
    running?: boolean;
    mode?: string;
    total?: number;
    done?: number;
    ok_count?: number;
    fail_count?: number;
    disabled_count?: number;
    current_site?: string;
    finished_at?: string;
    recent?: Array<{ key: string; name: string; type: string; ok: boolean; stage?: string; latency_ms?: number; error?: string }>;
  } | null>(null);
  const [siteFilter, setSiteFilter] = useState('');

  // 直播源健康检测与测速状态
  const [lives, setLives] = useState<LiveItem[]>([]);
  const [liveAutoDisable, setLiveAutoDisable] = useState(true);
  const [probingLives, setProbingLives] = useState(false);
  const [liveProbeSummary, setLiveProbeSummary] = useState<string>('');
  const [bridgeStatus, setBridgeStatus] = useState<{
    available?: boolean;
    native_abi?: string;
    loaded_jars?: number;
    cached_spiders?: number;
    error?: string;
  } | null>(null);

  // 网盘二维码弹窗状态
  const [qrState, setQrState] = useState<{
    provider: string;
    name: string;
    id: string;
    image?: string;
    status?: string;
    message?: string;
    manualCookie: string;
  } | null>(null);

  // 全平台客户端安装包列表
  const [downloads, setDownloads] = useState<Array<{
    filename: string;
    platform: string;
    arch: string;
    note: string;
    size: number;
    mtime: string;
    url: string;
  }>>([]);

  const loadAll = useCallback(async () => {
    try {
      const [rRes, pRes, lRes, hRes, dRes] = await Promise.all([
        fetch('/api/tvbox/repos?all=1', { cache: 'no-store' }),
        fetch('/api/tvbox/pan/providers', { cache: 'no-store' }),
        fetch('/api/tvbox/lives?all=1', { cache: 'no-store' }),
        fetch('/api/tvbox/health', { cache: 'no-store' }),
        fetch('/api/downloads', { cache: 'no-store' }),
      ]);
      const dJson = await dRes.json().catch(() => null);
      if (dJson?.ok && Array.isArray(dJson.data)) setDownloads(dJson.data);
      const rJson = await rRes.json();
      const pJson = await pRes.json();
      const lJson = await lRes.json();
      const hJson = await hRes.json();
      if (rJson?.ok && Array.isArray(rJson.data)) {
        setRepos(rJson.data);
      }
      if (pJson?.ok && Array.isArray(pJson.data)) {
        setProviders(pJson.data);
      }
      if (lJson?.ok && Array.isArray(lJson.data)) {
        setLives(lJson.data);
      }
      if (hJson?.ok && hJson.data?.engines_detail?.android_bridge) {
        setBridgeStatus(hJson.data.engines_detail.android_bridge);
      }
    } catch (e: any) {
      setErrorMsg(e?.message || '无法连接 TVBox 引擎');
    }
  }, []);

  const loadSites = useCallback(async (repoId: string) => {
    try {
      const q = repoId ? `?repo_id=${encodeURIComponent(repoId)}` : '';
      const r = await fetch(`/api/tvbox/sites${q}`, { cache: 'no-store' });
      const j = await r.json();
      if (j?.ok && Array.isArray(j.data)) setSites(j.data);
    } catch { /* ignore */ }
  }, []);

  useEffect(() => {
    loadAll();
    loadSites('');
  }, [loadAll, loadSites]);

  useEffect(() => {
    loadSites(selectedRepoId);
  }, [selectedRepoId, loadSites]);

  const handleImportUrl = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!importUrl.trim()) return;
    setBusy(true);
    setErrorMsg('');
    setStatusMsg('正在拉取并解析线上仓库...');
    try {
      const r = await fetch('/api/tvbox/repos/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: importUrl.trim(),
          name: importName.trim(),
          expandFirst,
        }),
      });
      const j = await r.json();
      if (!r.ok || !j?.ok) throw new Error(j?.error?.message || j?.error || '导入失败');
      setStatusMsg(
        j.data?.children?.length
          ? `已导入多仓「${j.data.repo?.name}」，共 ${j.data.children.length} 个子仓`
          : j.data?.lives_count > 0 && !(j.data?.sites_count > 0)
            ? `已导入直播源「${j.data.repo?.name}」，请在侧边栏“直播”页查看频道`
            : `已导入单仓「${j.data.repo?.name}」，共 ${j.data.sites_count || 0} 个站点${j.data?.lives_count ? ` + ${j.data.lives_count} 个直播源` : ''}`
      );
      setImportUrl('');
      setImportName('');
      await loadAll();
      await loadSites(selectedRepoId);
    } catch (err: any) {
      setErrorMsg(err?.message || '导入失败');
      setStatusMsg('');
    } finally {
      setBusy(false);
    }
  };

  const handleUploadFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setBusy(true);
    setErrorMsg('');
    setStatusMsg(`正在上传并解析 ${file.name}...`);
    try {
      const buf = await file.arrayBuffer();
      const r = await fetch('/api/tvbox/repos/upload', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
          'X-Filename': encodeURIComponent(file.name),
          'X-Repo-Name': encodeURIComponent(localName.trim() || file.name.replace(/\.[^.]+$/, '')),
        },
        body: buf,
      });
      const j = await r.json();
      if (!r.ok || !j?.ok) throw new Error(j?.error?.message || j?.error || '上传解析失败');
      setStatusMsg(`已导入本地包「${j.data.repo?.name}」`);
      setLocalName('');
      await loadAll();
      await loadSites('');
    } catch (err: any) {
      setErrorMsg(err?.message || '本地包导入失败');
      setStatusMsg('');
    } finally {
      setBusy(false);
      e.target.value = '';
    }
  };

  const handleImportLocalPath = async () => {
    if (!localPath.trim()) return;
    setBusy(true);
    setErrorMsg('');
    setStatusMsg('正在导入服务器本地包...');
    try {
      const r = await fetch('/api/tvbox/repos/upload', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          localPath: localPath.trim(),
          name: localName.trim(),
        }),
      });
      const j = await r.json();
      if (!r.ok || !j?.ok) throw new Error(j?.error?.message || j?.error || '导入失败');
      setStatusMsg(`已导入本地路径包「${j.data.repo?.name}」`);
      setLocalPath('');
      setLocalName('');
      await loadAll();
      await loadSites('');
    } catch (err: any) {
      setErrorMsg(err?.message || '本地包导入失败');
      setStatusMsg('');
    } finally {
      setBusy(false);
    }
  };

  const handleExpandRepo = async (repoId: string) => {
    setBusy(true);
    setErrorMsg('');
    setStatusMsg('正在展开加载子仓站点...');
    try {
      const r = await fetch(`/api/tvbox/repos/${encodeURIComponent(repoId)}/expand`, { method: 'POST' });
      const j = await r.json();
      if (!r.ok || !j?.ok) throw new Error(j?.error?.message || '加载失败');
      setStatusMsg(`加载完成（${j.data?.sites_count ?? 0} 个站点）`);
      setSelectedRepoId(repoId);
      await loadAll();
      await loadSites(repoId);
    } catch (err: any) {
      setErrorMsg(err?.message || '展开失败');
    } finally {
      setBusy(false);
    }
  };

  const handleToggleRepo = async (repo: RepoItem) => {
    await fetch(`/api/tvbox/repos/${encodeURIComponent(repo.id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: !repo.enabled }),
    });
    await loadAll();
    await loadSites(selectedRepoId);
  };

  const handleDeleteRepo = async (repoId: string) => {
    await fetch(`/api/tvbox/repos/${encodeURIComponent(repoId)}`, { method: 'DELETE' });
    if (selectedRepoId === repoId) setSelectedRepoId('');
    await loadAll();
    await loadSites('');
  };

  const handleToggleSite = async (site: SiteItem) => {
    await fetch(`/api/tvbox/sites/${encodeURIComponent(site.key)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: site.enabled ? 0 : 1 }),
    });
    await loadSites(selectedRepoId);
    await loadAll();
  };

  const handleProbe = async () => {
    setProbing(true);
    setProbeSummary('正在并发深度检测线路与片单可用性（JAR 单并发低内存模式）...');
    try {
      const r = await fetch('/api/tvbox/probe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          repo_id: selectedRepoId || undefined,
          autoDisable,
          reEnableOk: true,
          timeout: 9000,
        }),
      });
      const j = await r.json();
      if (!j?.ok) throw new Error(j?.error?.message || '检测失败');
      setProbeSummary(`检测完成：可用 ${j.data.ok_count} / ${j.data.total}${autoDisable ? '（无效线路与空仓库已自动隐藏）' : ''}`);
      await loadSites(selectedRepoId);
      await loadAll();
    } catch (err: any) {
      setProbeSummary(`检测失败：${err?.message}`);
    } finally {
      setProbing(false);
    }
  };

  const fetchDeepProbeStatus = useCallback(async () => {
    try {
      const r = await fetch('/api/tvbox/probe/status', { cache: 'no-store' });
      const j = await r.json();
      if (j?.ok && j.data) {
        setDeepProbeJob(j.data);
        return j.data;
      }
    } catch { /* ignore */ }
    return null;
  }, []);

  useEffect(() => {
    fetchDeepProbeStatus();
  }, [fetchDeepProbeStatus]);

  useEffect(() => {
    if (!deepProbeJob?.running) return;
    const timer = setInterval(async () => {
      const st = await fetchDeepProbeStatus();
      await loadSites(selectedRepoId);
      if (st && !st.running) {
        clearInterval(timer);
        setProbeSummary(
          `深度测播完成：可播 ${st.ok_count || 0} / ${st.total || 0}，自动禁用失效线路 ${st.disabled_count || 0} 条`
        );
        await loadAll();
      }
    }, 1500);
    return () => clearInterval(timer);
  }, [deepProbeJob?.running, fetchDeepProbeStatus, loadSites, selectedRepoId, loadAll]);

  const handleStartDeepProbe = async () => {
    setProbeSummary('正在启动深度测播（首页 → 分类 → 详情 → 拉流真播校验）...');
    try {
      const r = await fetch('/api/tvbox/probe/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'deep',
          repo_id: selectedRepoId || undefined,
          enabledOnly: onlyEnabledProbe,
          autoDisable: true,
          reEnableOk: false,
          timeout: 10000,
        }),
      });
      const j = await r.json();
      if (!j?.ok) throw new Error(j?.error?.message || '启动深度测播失败');
      setDeepProbeJob(j.data);
      setProbeSummary(`深度测播已启动：共 ${j.data?.total || 0} 条线路，正在逐条验证真实可播性...`);
    } catch (err: any) {
      setProbeSummary(`启动失败：${err?.message}`);
    }
  };

  const handleStopDeepProbe = async () => {
    await fetch('/api/tvbox/probe/stop', { method: 'POST' }).catch(() => null);
    await fetchDeepProbeStatus();
  };

  const handleToggleLive = async (live: LiveItem) => {
    await fetch(`/api/tvbox/lives/${encodeURIComponent(live.id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: live.enabled ? 0 : 1 }),
    });
    await loadAll();
  };

  const handleProbeLives = async () => {
    setProbingLives(true);
    setLiveProbeSummary('正在逐频道真实拉流测速并过滤失效/重复频道...');
    try {
      const r = await fetch('/api/tvbox/lives/probe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          autoDisable: liveAutoDisable,
          reEnableAlive: true,
          maxChannels: 120,
          timeout: 4500,
        }),
      });
      const j = await r.json();
      if (!j?.ok) throw new Error(j?.error?.message || '直播源测速失败');
      setLiveProbeSummary(
        `直播检测完成：可用源 ${j.data.ok_count} / ${j.data.total}，共保留 ${j.data.total_alive_channels} 条可播频道${liveAutoDisable ? '（失效源与黑屏频道已自动隐藏）' : ''}`
      );
      await loadAll();
    } catch (err: any) {
      setLiveProbeSummary(`直播检测失败：${err?.message}`);
    } finally {
      setProbingLives(false);
    }
  };

  // 网盘登录
  const startPanQr = async (p: PanProvider) => {
    setQrState({ provider: p.id, name: p.name, id: '', status: 'loading', message: '正在获取二维码...', manualCookie: '' });
    try {
      const r = await fetch('/api/tvbox/pan/qr', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider: p.id }),
      });
      const j = await r.json();
      const d = j?.data || {};
      const imgUrl = d.qr_data_url || d.qr || (d.qr_image && d.qr_url ? `/api/tvbox/img?url=${encodeURIComponent(d.qr_url)}` : '');
      setQrState({
        provider: p.id,
        name: p.name,
        id: d.id || '',
        image: imgUrl,
        status: d.status || 'pending',
        message: d.message || d.manual_hint || '请扫码登录',
        manualCookie: '',
      });
    } catch (e: any) {
      setQrState({
        provider: p.id,
        name: p.name,
        id: '',
        status: 'error',
        message: e?.message || '生成二维码失败，可粘贴 Cookie 手动录入',
        manualCookie: '',
      });
    }
  };

  useEffect(() => {
    if (
      !qrState?.id ||
      qrState.status === 'confirmed' ||
      qrState.status === 'success' ||
      qrState.status === 'expired' ||
      qrState.status === 'error' ||
      qrState.status === 'manual'
    ) {
      return;
    }
    const timer = setInterval(async () => {
      try {
        const r = await fetch(`/api/tvbox/pan/poll?id=${encodeURIComponent(qrState.id)}`, { cache: 'no-store' });
        const j = await r.json();
        const d = j?.data;
        if (!d) return;
        const done = d.status === 'success' || d.status === 'confirmed';
        setQrState((prev) =>
          prev
            ? {
                ...prev,
                status: d.status,
                image: d.qr_data_url || prev.image,
                message: done ? `${prev.name} 登录成功，Cookie 已自动保存` : (d.message || prev.message),
              }
            : null
        );
        if (done) {
          clearInterval(timer);
          setStatusMsg(`${qrState.name} 登录成功`);
          await loadAll();
        }
      } catch { /* ignore */ }
    }, 2000);
    return () => clearInterval(timer);
  }, [qrState?.id, qrState?.status, qrState?.name, loadAll]);

  const saveManualCookie = async () => {
    if (!qrState || !qrState.manualCookie.trim()) return;
    const r = await fetch('/api/tvbox/pan/cookie', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: qrState.provider, cookie: qrState.manualCookie.trim() }),
    });
    const j = await r.json();
    if (j?.ok) {
      setQrState(null);
      await loadAll();
    }
  };

  const logoutPan = async (id: string) => {
    await fetch(`/api/tvbox/pan/${encodeURIComponent(id)}`, { method: 'DELETE' });
    await loadAll();
  };

  const visibleSites = sites.filter((s) => {
    if (!siteFilter.trim()) return true;
    const q = siteFilter.toLowerCase();
    return s.name.toLowerCase().includes(q) || s.type.toLowerCase().includes(q) || s.key.toLowerCase().includes(q);
  });

  return (
    <div className='space-y-6'>
      {(statusMsg || errorMsg) && (
        <div
          className={`px-4 py-2.5 rounded-lg text-sm border ${
            errorMsg
              ? 'bg-red-50 dark:bg-red-900/20 border-red-200 dark:border-red-800 text-red-700 dark:text-red-300'
              : 'bg-green-50 dark:bg-green-900/20 border-green-200 dark:border-green-800 text-green-700 dark:text-green-300'
          }`}
        >
          {errorMsg || statusMsg}
        </div>
      )}

      {bridgeStatus && (
        <div
          className={`px-4 py-2.5 rounded-xl border text-xs flex flex-wrap items-center justify-between gap-2 ${
            bridgeStatus.available
              ? 'bg-emerald-50/80 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200'
              : 'bg-amber-50/80 dark:bg-amber-950/30 border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-200'
          }`}
        >
          <div className='flex items-center gap-2'>
            <span className={`w-2 h-2 rounded-full ${bridgeStatus.available ? 'bg-emerald-500 animate-pulse' : 'bg-amber-500'}`} />
            <span className='font-semibold'>Android ARM64 JAR 桥接器</span>
            <span>
              {bridgeStatus.available
                ? `在线 (${bridgeStatus.native_abi || 'arm64-v8a'}) · 已加载 ${bridgeStatus.loaded_jars || 0} 个加密 JAR / 缓存 ${bridgeStatus.cached_spiders || 0} 个爬虫 · 加固 JAR 线路已解锁`
                : `离线（当前仅纯 DEX/JS/PY/CMS 生效，可通过 ReDroid 或 headless AVD 启动 tvbox-android-bridge.apk 解锁加密 JAR）`}
            </span>
          </div>
        </div>
      )}

      {/* 1. 导入线上多仓/单仓 & 本地包 */}
      <div className='grid grid-cols-1 lg:grid-cols-2 gap-4'>
        <form onSubmit={handleImportUrl} className='p-4 rounded-xl border border-gray-200 dark:border-gray-700 bg-gray-50/70 dark:bg-gray-900/40 space-y-3'>
          <div className='flex items-center gap-2 font-semibold text-sm text-gray-800 dark:text-gray-100'>
            <Globe className='w-4 h-4 text-green-600' />
            导入线上 TVBox 仓库（单仓 / 多仓 / 图片隐写 / 加密）
          </div>
          <input
            type='text'
            value={importUrl}
            onChange={(e) => setImportUrl(e.target.value)}
            placeholder='粘贴仓库 URL（多仓 .json / .txt 或单仓 .json）'
            className='w-full px-3 py-2 text-sm rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800'
          />
          <div className='flex flex-wrap items-center gap-2'>
            <input
              type='text'
              value={importName}
              onChange={(e) => setImportName(e.target.value)}
              placeholder='仓库别名（可选）'
              className='flex-1 min-w-[140px] px-3 py-2 text-sm rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800'
            />
            <label className='flex items-center gap-1.5 text-xs text-gray-600 dark:text-gray-300'>
              <input type='checkbox' checked={expandFirst} onChange={(e) => setExpandFirst(e.target.checked)} />
              多仓自动展开首条
            </label>
            <button
              type='submit'
              disabled={busy}
              className='px-4 py-2 text-sm font-medium bg-green-600 hover:bg-green-700 text-white rounded-lg disabled:opacity-50'
            >
              {busy ? '导入中...' : '导入网址'}
            </button>
          </div>
        </form>

        <div className='p-4 rounded-xl border border-gray-200 dark:border-gray-700 bg-gray-50/70 dark:bg-gray-900/40 space-y-3'>
          <div className='flex items-center gap-2 font-semibold text-sm text-gray-800 dark:text-gray-100'>
            <FileArchive className='w-4 h-4 text-blue-600' />
            导入本地包（.zip / .7z / .json / .jar / .py / .js）
          </div>
          <div className='flex flex-wrap items-center gap-2'>
            <input
              type='text'
              value={localName}
              onChange={(e) => setLocalName(e.target.value)}
              placeholder='本地包别名（可选）'
              className='flex-1 min-w-[140px] px-3 py-2 text-sm rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800'
            />
            <label className='inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium bg-blue-600 hover:bg-blue-700 text-white rounded-lg cursor-pointer'>
              <Upload className='w-4 h-4' />
              上传压缩包/脚本
              <input type='file' accept='.zip,.7z,.json,.txt,.jar,.py,.js' className='hidden' onChange={handleUploadFile} disabled={busy} />
            </label>
          </div>
          <div className='flex gap-2'>
            <input
              type='text'
              value={localPath}
              onChange={(e) => setLocalPath(e.target.value)}
              placeholder='或填服务器本地路径（如 /path/to/tvbox.7z）'
              className='flex-1 px-3 py-2 text-sm rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800'
            />
            <button
              type='button'
              onClick={handleImportLocalPath}
              disabled={busy || !localPath.trim()}
              className='px-4 py-2 text-sm font-medium bg-gray-700 hover:bg-gray-800 text-white rounded-lg disabled:opacity-50'
            >
              路径导入
            </button>
          </div>
        </div>
      </div>

      {/* 2. 多仓 / 子仓管理 */}
      <div className='space-y-2'>
        <div className='flex items-center justify-between'>
          <h3 className='text-sm font-semibold text-gray-800 dark:text-gray-100 flex items-center gap-2'>
            <FolderGit2 className='w-4 h-4 text-green-600' />
            已导入仓库与多仓子线路（{repos.length} 个主仓）
          </h3>
          <button
            type='button'
            onClick={() => { setSelectedRepoId(''); loadAll(); }}
            className='text-xs text-blue-600 dark:text-blue-400 hover:underline'
          >
            查看全部线路
          </button>
        </div>

        {repos.length === 0 ? (
          <div className='p-6 text-center rounded-xl border border-dashed border-gray-300 dark:border-gray-700 text-sm text-gray-500'>
            当前为空壳状态（0 仓库），请在上方导入线上仓库或本地压缩包。
          </div>
        ) : (
          <div className='space-y-2'>
            {repos.map((repo) => (
              <div key={repo.id} className='p-3 rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800/60 space-y-2'>
                <div className='flex flex-wrap items-center justify-between gap-2'>
                  <div className='flex items-center gap-2 min-w-0'>
                    <span className='px-2 py-0.5 text-[11px] rounded bg-green-100 dark:bg-green-900/40 text-green-700 dark:text-green-300'>
                      {repo.kind === 'multi' || repo.kind === 'warehouse'
                        ? '多仓'
                        : repo.kind === 'local'
                          ? '本地包'
                          : repo.kind === 'live'
                            ? '直播源'
                            : '单仓'}
                    </span>
                    <button
                      type='button'
                      onClick={() => setSelectedRepoId(repo.id)}
                      className={`font-medium text-sm truncate hover:underline ${selectedRepoId === repo.id ? 'text-green-600' : 'text-gray-900 dark:text-gray-100'}`}
                    >
                      {repo.name}
                    </button>
                    <span className='text-xs text-gray-400 truncate max-w-[260px]'>{repo.source_url}</span>
                  </div>
                  <div className='flex items-center gap-1.5'>
                    <button
                      type='button'
                      onClick={() => handleExpandRepo(repo.id)}
                      className='px-2.5 py-1 text-xs rounded bg-gray-100 dark:bg-gray-700 hover:bg-gray-200 inline-flex items-center gap-1'
                      title='刷新/更新'
                    >
                      <RefreshCw className='w-3 h-3' /> 刷新
                    </button>
                    <button
                      type='button'
                      onClick={() => handleToggleRepo(repo)}
                      className={`px-2.5 py-1 text-xs rounded inline-flex items-center gap-1 ${repo.enabled ? 'bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-300' : 'bg-gray-200 text-gray-600'}`}
                    >
                      <Power className='w-3 h-3' /> {repo.enabled ? '已启用' : '已停用'}
                    </button>
                    <button
                      type='button'
                      onClick={() => handleDeleteRepo(repo.id)}
                      className='px-2.5 py-1 text-xs rounded bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-300 inline-flex items-center gap-1'
                    >
                      <Trash2 className='w-3 h-3' /> 删除
                    </button>
                  </div>
                </div>

                {repo.children && repo.children.length > 0 && (
                  <div className='pl-3 pt-1 flex flex-wrap gap-1.5'>
                    {repo.children.map((ch) => (
                      <div
                        key={ch.id}
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs border ${
                          selectedRepoId === ch.id
                            ? 'border-green-500 bg-green-50 dark:bg-green-900/30 text-green-700 dark:text-green-300'
                            : 'border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-900/40'
                        }`}
                      >
                        <ChevronRight className='w-3 h-3 opacity-60' />
                        <button
                          type='button'
                          onClick={() => (ch.site_count > 0 ? setSelectedRepoId(ch.id) : handleExpandRepo(ch.id))}
                          className='font-medium hover:underline'
                        >
                          {ch.name} {ch.site_count > 0 ? `(${ch.enabled_count}/${ch.site_count})` : '(未展开·点此加载)'}
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 3. 站点与一键健康检测 */}
      <div className='space-y-3'>
        <div className='flex flex-wrap items-center justify-between gap-2'>
          <div className='flex items-center gap-2'>
            <Activity className='w-4 h-4 text-emerald-600' />
            <span className='text-sm font-semibold text-gray-800 dark:text-gray-100'>
              线路与站点列表（{visibleSites.length} 条）
            </span>
          </div>
          <div className='flex flex-wrap items-center gap-2'>
            <input
              type='text'
              value={siteFilter}
              onChange={(e) => setSiteFilter(e.target.value)}
              placeholder='按名称 / 类型过滤 (jar / py / js / cms / t4)'
              className='px-3 py-1.5 text-xs rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800'
            />
            <label className='flex items-center gap-1 text-xs text-gray-600 dark:text-gray-300'>
              <input type='checkbox' checked={autoDisable} onChange={(e) => setAutoDisable(e.target.checked)} />
              失效自动隐藏
            </label>
            <label className='flex items-center gap-1 text-xs text-gray-600 dark:text-gray-300'>
              <input type='checkbox' checked={onlyEnabledProbe} onChange={(e) => setOnlyEnabledProbe(e.target.checked)} />
              仅测已启用
            </label>
            <button
              type='button'
              disabled={probing || Boolean(deepProbeJob?.running) || sites.length === 0}
              onClick={handleProbe}
              className='px-3 py-1.5 text-xs font-medium bg-gray-600 hover:bg-gray-700 text-white rounded-lg inline-flex items-center gap-1.5 disabled:opacity-50'
            >
              {probing ? <Loader2 className='w-3.5 h-3.5 animate-spin' /> : <Activity className='w-3.5 h-3.5' />}
              快速测首屏
            </button>
            <button
              type='button'
              disabled={probing || Boolean(deepProbeJob?.running) || sites.length === 0}
              onClick={handleStartDeepProbe}
              data-testid='deep-probe-btn'
              className='px-3 py-1.5 text-xs font-medium bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg inline-flex items-center gap-1.5 disabled:opacity-50'
            >
              {deepProbeJob?.running ? <Loader2 className='w-3.5 h-3.5 animate-spin' /> : <Activity className='w-3.5 h-3.5' />}
              {deepProbeJob?.running ? '深度测播中...' : '一键深度测播并自动禁用'}
            </button>
            {deepProbeJob?.running && (
              <button
                type='button'
                onClick={handleStopDeepProbe}
                className='px-2.5 py-1.5 text-xs font-medium bg-red-600 hover:bg-red-700 text-white rounded-lg'
              >
                停止检测
              </button>
            )}
          </div>
        </div>

        {deepProbeJob && (deepProbeJob.total || 0) > 0 && (deepProbeJob.running || deepProbeJob.done) && (
          <div className='p-3 rounded-lg border border-emerald-200 dark:border-emerald-800 bg-emerald-50/60 dark:bg-emerald-950/20 space-y-2 text-xs'>
            <div className='flex flex-wrap items-center justify-between gap-2'>
              <span className='font-medium text-emerald-800 dark:text-emerald-200'>
                {deepProbeJob.running
                  ? `深度测播进度：${deepProbeJob.done || 0} / ${deepProbeJob.total || 0}（当前：${deepProbeJob.current_site || '...'}）`
                  : `深度测播结束：${deepProbeJob.done || 0} / ${deepProbeJob.total || 0}`}
              </span>
              <span className='text-gray-600 dark:text-gray-300'>
                可播 <strong className='text-green-600'>{deepProbeJob.ok_count || 0}</strong> · 失效已禁用 <strong className='text-red-500'>{deepProbeJob.disabled_count || 0}</strong>
              </span>
            </div>
            <div className='w-full h-2 rounded-full bg-gray-200 dark:bg-gray-700 overflow-hidden'>
              <div
                className='h-full bg-emerald-600 transition-all duration-300'
                style={{ width: `${Math.min(100, Math.round(((deepProbeJob.done || 0) / Math.max(1, deepProbeJob.total || 1)) * 100))}%` }}
              />
            </div>
          </div>
        )}

        {probeSummary && (
          <div className='text-xs text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-900/20 px-3 py-2 rounded-lg'>
            {probeSummary}
          </div>
        )}

        {visibleSites.length > 0 && (
          <div className='max-h-80 overflow-y-auto rounded-xl border border-gray-200 dark:border-gray-700 divide-y divide-gray-100 dark:divide-gray-800'>
            {visibleSites.slice(0, 150).map((s) => (
              <div key={s.key} className='flex items-center justify-between gap-2 px-3 py-2 text-xs bg-white dark:bg-gray-900/30'>
                <div className='flex items-center gap-2 min-w-0'>
                  <span className='px-1.5 py-0.5 rounded bg-gray-100 dark:bg-gray-800 font-mono text-[10px] uppercase'>
                    {s.type}
                  </span>
                  <span className='font-medium truncate text-gray-900 dark:text-gray-100'>{s.name}</span>
                  {s.repo_name && <span className='text-gray-400 truncate'>[{s.repo_name}]</span>}
                  {s.probe?.at && (
                    s.probe.ok
                      ? <span className='inline-flex items-center gap-0.5 text-green-600'><CheckCircle className='w-3 h-3' /> {s.probe.latency_ms}ms</span>
                      : <span className='inline-flex items-center gap-0.5 text-red-500'><XCircle className='w-3 h-3' /> {s.probe.error?.slice(0, 28)}</span>
                  )}
                </div>
                <button
                  type='button'
                  onClick={() => handleToggleSite(s)}
                  className={`px-2 py-0.5 rounded text-[11px] flex-shrink-0 ${
                    s.enabled
                      ? 'bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-300'
                      : 'bg-gray-200 text-gray-600 dark:bg-gray-700 dark:text-gray-300'
                  }`}
                >
                  {s.enabled ? '启用中' : '已隐藏'}
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 3.5. 直播源健康检测与频道测速 */}
      <div className='space-y-3 pt-2 border-t border-gray-200 dark:border-gray-700'>
        <div className='flex flex-wrap items-center justify-between gap-2'>
          <div className='flex items-center gap-2'>
            <Radio className='w-4 h-4 text-blue-600' />
            <span className='text-sm font-semibold text-gray-800 dark:text-gray-100'>
              直播源检测与频道测速（{lives.filter((l) => l.enabled).length} / {lives.length} 条启用）
            </span>
          </div>
          <div className='flex flex-wrap items-center gap-2'>
            <label className='flex items-center gap-1 text-xs text-gray-600 dark:text-gray-300'>
              <input type='checkbox' checked={liveAutoDisable} onChange={(e) => setLiveAutoDisable(e.target.checked)} />
              失效自动隐藏
            </label>
            <button
              type='button'
              disabled={probingLives || lives.length === 0}
              onClick={handleProbeLives}
              className='px-3 py-1.5 text-xs font-medium bg-blue-600 hover:bg-blue-700 text-white rounded-lg inline-flex items-center gap-1.5 disabled:opacity-50'
            >
              {probingLives ? <Loader2 className='w-3.5 h-3.5 animate-spin' /> : <Activity className='w-3.5 h-3.5' />}
              一键检测直播源与测速
            </button>
          </div>
        </div>

        {liveProbeSummary && (
          <div className='text-xs text-blue-700 dark:text-blue-300 bg-blue-50 dark:bg-blue-900/20 px-3 py-2 rounded-lg'>
            {liveProbeSummary}
          </div>
        )}

        {lives.length > 0 && (
          <div className='max-h-64 overflow-y-auto rounded-xl border border-gray-200 dark:border-gray-700 divide-y divide-gray-100 dark:divide-gray-800'>
            {lives.map((l) => (
              <div key={l.id} className='flex items-center justify-between gap-2 px-3 py-2 text-xs bg-white dark:bg-gray-900/30'>
                <div className='flex items-center gap-2 min-w-0'>
                  <span className='font-medium truncate text-gray-900 dark:text-gray-100'>{l.name}</span>
                  {l.repo_name && <span className='text-gray-400 truncate'>[{l.repo_name}]</span>}
                  {l.probe?.at && (
                    l.probe.ok
                      ? (
                        <span className='inline-flex items-center gap-1 text-green-600 flex-shrink-0'>
                          <CheckCircle className='w-3 h-3' />
                          {l.probe.alive_count} 频道 · {l.probe.avg_latency_ms}ms
                        </span>
                      )
                      : (
                        <span className='inline-flex items-center gap-1 text-red-500 flex-shrink-0'>
                          <XCircle className='w-3 h-3' />
                          {(l.probe.error || '不可用').slice(0, 32)}
                        </span>
                      )
                  )}
                </div>
                <button
                  type='button'
                  onClick={() => handleToggleLive(l)}
                  className={`px-2 py-0.5 rounded text-[11px] flex-shrink-0 ${
                    l.enabled
                      ? 'bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-300'
                      : 'bg-gray-200 text-gray-600 dark:bg-gray-700 dark:text-gray-300'
                  }`}
                >
                  {l.enabled ? '启用中' : '已隐藏'}
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 4. 网盘扫码 / Cookie 登录（夸克直连 & 分享链自动转存播放） */}
      <div className='space-y-3 pt-2 border-t border-gray-200 dark:border-gray-700'>
        <h3 className='text-sm font-semibold text-gray-800 dark:text-gray-100 flex items-center gap-2'>
          <Cloud className='w-4 h-4 text-blue-500' />
          网盘账号登录（登录后自动复用至夸克/网盘搜索线路）
        </h3>
        <div className='grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-2.5'>
          {providers.map((p) => (
            <div key={p.id} className='p-2.5 rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800/50 flex flex-col justify-between gap-2'>
              <div className='flex items-center justify-between text-xs'>
                <span className='font-medium text-gray-800 dark:text-gray-100'>{p.name}</span>
                <span className={`px-1.5 py-0.5 rounded text-[10px] ${p.logged_in ? 'bg-green-100 text-green-700' : 'bg-gray-100 dark:bg-gray-700 text-gray-500'}`}>
                  {p.logged_in ? '已登录' : '未登录'}
                </span>
              </div>
              <div className='flex gap-1.5'>
                <button
                  type='button'
                  onClick={() => startPanQr(p)}
                  className='flex-1 px-2 py-1 text-[11px] rounded bg-blue-600 hover:bg-blue-700 text-white'
                >
                  {(p.qr_supported ?? p.qr) ? '扫码/配置' : '配置'}
                </button>
                {p.logged_in && (
                  <button
                    type='button'
                    onClick={() => logoutPan(p.id)}
                    className='px-2 py-1 text-[11px] rounded bg-red-100 text-red-700'
                  >
                    退出
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>

        {qrState && (
          <div className='p-4 rounded-xl border border-blue-200 dark:border-blue-800 bg-blue-50/50 dark:bg-blue-950/30 space-y-3'>
            <div className='flex items-center justify-between gap-2'>
              <div className='flex items-center gap-2'>
                <span className='font-semibold text-sm'>{qrState.name} 登录</span>
                <span className='px-2 py-0.5 text-[11px] rounded bg-blue-100 dark:bg-blue-900/50 text-blue-700 dark:text-blue-200'>
                  {qrState.status === 'pending'
                    ? '等待扫码'
                    : qrState.status === 'scanned'
                      ? '已扫码，请确认'
                      : qrState.status === 'success' || qrState.status === 'confirmed'
                        ? '登录成功'
                        : qrState.status === 'expired'
                          ? '已过期，请刷新'
                          : qrState.status === 'loading'
                            ? '生成中...'
                            : '请配置或扫码'}
                </span>
              </div>
              <div className='flex items-center gap-3'>
                <button
                  type='button'
                  onClick={() => {
                    const p = providers.find((x) => x.id === qrState.provider);
                    if (p) startPanQr(p);
                  }}
                  className='text-xs text-blue-600 dark:text-blue-400 hover:underline inline-flex items-center gap-1'
                >
                  <RefreshCw className='w-3 h-3' /> 刷新二维码
                </button>
                <button type='button' onClick={() => setQrState(null)} className='text-xs text-gray-500 hover:underline'>关闭</button>
              </div>
            </div>
            {qrState.image && (
              <div className='flex flex-col sm:flex-row items-center gap-4'>
                <img src={qrState.image} alt='扫码二维码' className='w-44 h-44 rounded-lg bg-white p-2 border shadow-sm' />
                <div className='text-xs text-gray-600 dark:text-gray-300 space-y-1'>
                  <p className='font-medium text-gray-800 dark:text-gray-100'>请使用对应手机 App 扫描左侧二维码</p>
                  <p>{qrState.message}</p>
                </div>
              </div>
            )}
            {!qrState.image && (
              <p className='text-xs text-gray-600 dark:text-gray-300'>{qrState.message}</p>
            )}
            <div className='flex gap-2'>
              <input
                type='text'
                value={qrState.manualCookie}
                onChange={(e) => setQrState((prev) => prev ? { ...prev, manualCookie: e.target.value } : null)}
                placeholder='若当前网络风控无法出码，可直接粘贴网页端 Cookie 保存'
                className='flex-1 px-3 py-1.5 text-xs rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800'
              />
              <button
                type='button'
                onClick={saveManualCookie}
                className='px-3 py-1.5 text-xs bg-green-600 text-white rounded-lg'
              >
                保存 Cookie
              </button>
            </div>
          </div>
        )}
      </div>

      {/* 5. 全平台客户端安装包下载 */}
      <div className='space-y-3 pt-2 border-t border-gray-200 dark:border-gray-700'>
        <h3 className='text-sm font-semibold text-gray-800 dark:text-gray-100 flex items-center gap-2'>
          <Laptop className='w-4 h-4 text-emerald-500' />
          全平台客户端安装包下载（macOS / iOS / Android / TV / Linux）
        </h3>
        {downloads.length === 0 ? (
          <p className='text-xs text-gray-500 dark:text-gray-400'>
            暂未检测到编译产物。
          </p>
        ) : (
          <div className='grid grid-cols-1 md:grid-cols-2 gap-2.5'>
            {downloads.map((item) => {
              const sizeMb = (item.size / (1024 * 1024)).toFixed(1);
              return (
                <div
                  key={item.filename}
                  className='p-3 rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800/50 flex items-center justify-between gap-3'
                >
                  <div className='min-w-0 space-y-0.5'>
                    <div className='flex items-center gap-2 flex-wrap'>
                      <span className='text-xs font-semibold text-gray-900 dark:text-gray-100'>
                        {item.platform}
                      </span>
                      <span className='px-1.5 py-0.5 text-[10px] rounded bg-emerald-100 dark:bg-emerald-900/40 text-emerald-700 dark:text-emerald-300'>
                        {item.arch}
                      </span>
                      <span className='text-[11px] text-gray-500 dark:text-gray-400'>
                        {sizeMb} MB
                      </span>
                    </div>
                    <p className='text-[11px] font-mono text-gray-500 dark:text-gray-400 truncate'>
                      {item.filename}
                    </p>
                    {item.note && (
                      <p className='text-[11px] text-gray-500 dark:text-gray-400'>
                        {item.note}
                      </p>
                    )}
                  </div>
                  <a
                    href={item.url}
                    download={item.filename}
                    className='flex-shrink-0 inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm'
                  >
                    <Download className='w-3.5 h-3.5' />
                    下载
                  </a>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
