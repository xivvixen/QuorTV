/* eslint-disable @typescript-eslint/no-explicit-any, @next/next/no-img-element */
'use client';

import {
  Activity,
  ChevronLeft,
  ChevronRight,
  Compass,
  FolderGit2,
  Loader2,
  RefreshCw,
  Search,
  Settings,
} from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import React, { useCallback, useEffect, useRef, useState } from 'react';

import PageLayout from '@/components/PageLayout';

interface RepoItem {
  id: string;
  name: string;
  kind: string;
  parent_id: string;
  enabled: boolean;
  meta?: { loaded?: boolean; [k: string]: any };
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
  enabled: number;
  searchable: number;
}

interface ClassItem {
  type_id: string;
  type_name: string;
}

interface VodItem {
  vod_id: string;
  vod_name: string;
  vod_pic?: string;
  vod_remarks?: string;
  vod_year?: string;
}

const TYPE_LABEL: Record<string, string> = {
  cms: 'CMS',
  cms_xml: 'XML',
  cms_html: 'HTML',
  spider_jar: 'JAR',
  spider_js: 'JS',
  spider_py: 'PY',
  tvbox_t4: 'T4',
  quark: '网盘',
  m3u8: '直连',
};

const SHELF_CACHE_KEY = 'quortv_sources_shelf_v1';
const SHELF_TTL_MS = 6 * 60 * 60 * 1000;

export default function SourcesPage() {
  const router = useRouter();
  const [repos, setRepos] = useState<RepoItem[]>([]);
  const [activeRootRepoId, setActiveRootRepoId] = useState<string>('');
  const [activeSubRepoId, setActiveSubRepoId] = useState<string>('');
  const [sites, setSites] = useState<SiteItem[]>([]);
  const [activeSiteKey, setActiveSiteKey] = useState<string>('');
  const [hasQuark, setHasQuark] = useState(false);
  const [rankOpen, setRankOpen] = useState(false);
  const [rankRows, setRankRows] = useState<any[]>([]);
  const [rankNames, setRankNames] = useState<Record<string, string>>({});

  const [loadingRepos, setLoadingRepos] = useState(true);
  const [loadingVod, setLoadingVod] = useState(false);
  const [expandingId, setExpandingId] = useState<string>('');
  const [errorMsg, setErrorMsg] = useState<string>('');

  const [classes, setClasses] = useState<ClassItem[]>([]);
  const [activeTid, setActiveTid] = useState<string>('');
  const [page, setPage] = useState<number>(1);
  const [pagecount, setPagecount] = useState<number>(1);
  const [vodList, setVodList] = useState<VodItem[]>([]);
  const [filtersMap, setFiltersMap] = useState<Record<string, any[]>>({});
  const [selectedFilters, setSelectedFilters] = useState<Record<string, string>>({});
  const [siteQuery, setSiteQuery] = useState<string>('');
  const [isSiteSearchMode, setIsSiteSearchMode] = useState<boolean>(false);
  const [failedImgs, setFailedImgs] = useState<Record<string, boolean>>({});
  const loadSeqRef = useRef<number>(0);

  useEffect(() => {
    setFailedImgs({});
  }, [vodList]);

  const applyRepos = useCallback((cleanRepos: RepoItem[], quarkLoggedIn: boolean) => {
    setRepos(cleanRepos);
    if (cleanRepos.length > 0) {
      setActiveRootRepoId((prev) => {
        if (prev && cleanRepos.some((r) => r.id === prev)) return prev;
        const first =
          cleanRepos.find((r) =>
            r.children?.length
              ? r.children.some((c) => c.enabled_count > 0)
              : r.enabled_count > 0
          ) || cleanRepos[0];
        if (first.children && first.children.length > 0) {
          const loadedChild =
            first.children.find((c: RepoItem) => c.enabled && c.enabled_count > 0) ||
            first.children.find((c: RepoItem) => c.enabled && c.site_count > 0) ||
            first.children[0];
          setActiveSubRepoId((sp) => sp || loadedChild.id);
        } else {
          setActiveSubRepoId((sp) => sp || first.id);
        }
        return first.id;
      });
    } else if (quarkLoggedIn) {
      setActiveSiteKey((sk) => sk || 'builtin_quark');
    }
  }, []);

  const loadReposAndPan = useCallback(async (force = false) => {
    let usedCache = false;
    if (!force && typeof window !== 'undefined') {
      try {
        const raw = window.localStorage.getItem(SHELF_CACHE_KEY);
        if (raw) {
          const snap = JSON.parse(raw);
          if (snap && Array.isArray(snap.repos) && Date.now() - (snap.savedAt || 0) < SHELF_TTL_MS) {
            setHasQuark(Boolean(snap.hasQuark));
            applyRepos(snap.repos, Boolean(snap.hasQuark));
            setLoadingRepos(false);
            usedCache = true;
          }
        }
      } catch { /* ignore */ }
    }
    if (!usedCache) setLoadingRepos(true);
    try {
      const [rRes, pRes, sRes] = await Promise.all([
        fetch('/api/tvbox/repos', { cache: 'no-store' }),
        fetch('/api/tvbox/pan/providers', { cache: 'no-store' }),
        fetch('/api/search/resources', { cache: 'no-store' }),
      ]);
      const rJson = await rRes.json();
      const pJson = await pRes.json();
      const sJson = await sRes.json().catch(() => []);
      const isLunaResource = (x: any) =>
        !!x?.api && !String(x.key || '').startsWith('tvbox:') && !String(x.key || '').startsWith('__luna__');
      const lunaCount = Array.isArray(sJson) ? sJson.filter(isLunaResource).length : 0;
      const quarkLoggedIn = !!(pJson?.ok && Array.isArray(pJson.data) && pJson.data.find((x: any) => x.id === 'quark' && x.logged_in));
      setHasQuark(quarkLoggedIn);

      if (rJson?.ok && Array.isArray(rJson.data)) {
        const cleanRepos: RepoItem[] = [
          ...(lunaCount > 0
            ? [{ id: '__luna__', name: '订阅线路', kind: 'single', parent_id: '', enabled: true, site_count: lunaCount, enabled_count: lunaCount }]
            : []),
          ...rJson.data
            .filter((r: RepoItem) => r.enabled && r.kind !== 'live')
            .map((r: RepoItem) => {
            if (Array.isArray(r.children) && r.children.length > 0) {
              const visibleChildren = r.children.filter(
                (ch: RepoItem) =>
                  ch.enabled &&
                  ch.kind !== 'live' &&
                  (ch.enabled_count > 0 || (!ch.meta?.loaded && ch.site_count === 0))
              );
              return { ...r, children: visibleChildren };
            }
            return r;
          })
          .filter((r: RepoItem) => {
            if (r.kind === 'multi' || r.kind === 'warehouse' || r.kind === 'local') {
              return (r.children && r.children.length > 0) || r.enabled_count > 0;
            }
            return r.enabled_count > 0;
          }),
        ];
        applyRepos(cleanRepos, quarkLoggedIn);
        if (typeof window !== 'undefined') {
          try {
            window.localStorage.setItem(
              SHELF_CACHE_KEY,
              JSON.stringify({ savedAt: Date.now(), repos: cleanRepos, hasQuark: quarkLoggedIn })
            );
          } catch { /* ignore */ }
        }
      }
    } catch (e: any) {
      if (!usedCache) setErrorMsg(e?.message || '无法加载仓库列表');
    } finally {
      setLoadingRepos(false);
    }
  }, [applyRepos]);

  useEffect(() => {
    loadReposAndPan(false);
  }, [loadReposAndPan]);

  const effectiveRepoId = activeSubRepoId || activeRootRepoId;

  const loadRepoSites = useCallback(async (repoId: string) => {
    if (!repoId) {
      setSites([]);
      return;
    }
    if (repoId === '__luna__') {
      try {
        const r = await fetch('/api/search/resources', { cache: 'no-store' });
        const j = await r.json();
        const list: SiteItem[] = Array.isArray(j)
          ? j
              .filter(
                (x: any) =>
                  x?.api &&
                  !String(x.key || '').startsWith('tvbox:') &&
                  !String(x.key || '').startsWith('__luna__')
              )
              .map((x: any) => ({
              key: String(x.key),
              repo_id: '__luna__',
              name: String(x.name || x.key),
              type: 'cms',
              enabled: 1,
              searchable: 1,
            }))
          : [];
        setSites(list);
        if (list.length > 0) {
          setActiveSiteKey((prev) => (list.some((s) => s.key === prev) ? prev : list[0].key));
        } else {
          setActiveSiteKey('');
          setClasses([]);
          setVodList([]);
        }
      } catch {
        setSites([]);
      }
      return;
    }
    try {
      const r = await fetch(`/api/tvbox/sites?repo_id=${encodeURIComponent(repoId)}&enabled=1`, { cache: 'no-store' });
      const j = await r.json();
      if (j?.ok && Array.isArray(j.data)) {
        setSites(j.data);
        if (j.data.length > 0) {
          setActiveSiteKey((prev) => (j.data.some((s: SiteItem) => s.key === prev) ? prev : j.data[0].key));
        } else {
          setActiveSiteKey('');
          setClasses([]);
          setVodList([]);
        }
      }
    } catch { /* ignore */ }
  }, []);

  useEffect(() => {
    loadRepoSites(effectiveRepoId);
  }, [effectiveRepoId, loadRepoSites]);

  const loadSiteHome = useCallback(async (siteKey: string, nocache = false) => {
    if (!siteKey) return;
    const mySeq = ++loadSeqRef.current;
    setLoadingVod(true);
    setErrorMsg('');
    setIsSiteSearchMode(false);
    setActiveTid('');
    setPage(1);
    setSelectedFilters({});
    const nc = nocache ? '&nocache=1' : '';
    try {
      let r = await fetch(`/api/tvbox/home?site=${encodeURIComponent(siteKey)}${nc}`, { cache: 'no-store' });
      let j = await r.json();
      if (mySeq !== loadSeqRef.current) return;
      if (!r.ok || !j?.ok) throw new Error(j?.error?.message || '站点首页加载失败');
      let cls: ClassItem[] = j.data.class || [];
      let homeList: VodItem[] = j.data.list || [];
      // 若命中瞬时缓存空页，自动带 nocache=1 重试一次
      if (!nocache && cls.length === 0 && homeList.length === 0) {
        r = await fetch(`/api/tvbox/home?site=${encodeURIComponent(siteKey)}&nocache=1`, { cache: 'no-store' });
        j = await r.json();
        if (mySeq !== loadSeqRef.current) return;
        if (r.ok && j?.ok) {
          cls = j.data.class || [];
          homeList = j.data.list || [];
        }
      }
      setClasses(cls);
      setFiltersMap(j.data.filters || {});
      setPagecount(1);

      if (homeList.length > 0 || cls.length === 0) {
        setVodList(homeList);
      } else {
        // 首页推荐列表为空但存在原生分类时，自动拉取首个非空分类避免打开一片空白
        let resolvedList: VodItem[] = [];
        let resolvedTid = cls[0].type_id;
        let resolvedPage = 1;
        let resolvedPagecount = 1;
        for (const c of cls.slice(0, 3)) {
          try {
            const cr = await fetch(
              `/api/tvbox/category?site=${encodeURIComponent(siteKey)}&tid=${encodeURIComponent(c.type_id)}&page=1${nc}`,
              { cache: 'no-store' }
            );
            const cj = await cr.json();
            if (mySeq !== loadSeqRef.current) return;
            const cList = (cj?.ok && Array.isArray(cj.data?.list)) ? cj.data.list : [];
            if (cList.length > 0) {
              resolvedList = cList;
              resolvedTid = c.type_id;
              resolvedPage = Number(cj.data?.page) || 1;
              resolvedPagecount = Number(cj.data?.pagecount) || 1;
              break;
            }
          } catch { /* try next category */ }
        }
        if (mySeq !== loadSeqRef.current) return;
        setActiveTid(resolvedTid);
        setPage(resolvedPage);
        setPagecount(resolvedPagecount);
        setVodList(resolvedList);
      }
    } catch (e: any) {
      if (mySeq !== loadSeqRef.current) return;
      setErrorMsg(e?.message || '站点加载失败');
      setClasses([]);
      setVodList([]);
    } finally {
      if (mySeq === loadSeqRef.current) setLoadingVod(false);
    }
  }, []);

  useEffect(() => {
    if (activeSiteKey) {
      loadSiteHome(activeSiteKey);
    }
  }, [activeSiteKey, loadSiteHome]);

  const loadCategory = async (tid: string, targetPage = 1, extObj?: Record<string, string>, nocache = false) => {
    if (!activeSiteKey) return;
    setLoadingVod(true);
    setErrorMsg('');
    setIsSiteSearchMode(false);
    setActiveTid(tid);
    setPage(targetPage);
    const ex = extObj || selectedFilters;
    const extParam = Object.keys(ex).length ? `&extend=${encodeURIComponent(JSON.stringify(ex))}` : '';
    const nc = nocache ? '&nocache=1' : '';
    try {
      const r = await fetch(
        `/api/tvbox/category?site=${encodeURIComponent(activeSiteKey)}&tid=${encodeURIComponent(tid)}&page=${targetPage}${extParam}${nc}`,
        { cache: 'no-store' }
      );
      const j = await r.json();
      if (!r.ok || !j?.ok) throw new Error(j?.error?.message || '分类加载失败');
      setVodList(j.data.list || []);
      setPage(Number(j.data.page) || targetPage);
      setPagecount(Number(j.data.pagecount) || 1);
    } catch (e: any) {
      setErrorMsg(e?.message || '分类加载失败');
    } finally {
      setLoadingVod(false);
    }
  };

  const handleSiteSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeSiteKey || !siteQuery.trim()) return;
    setLoadingVod(true);
    setErrorMsg('');
    setIsSiteSearchMode(true);
    try {
      const r = await fetch(
        `/api/tvbox/search?sites=${encodeURIComponent(activeSiteKey)}&wd=${encodeURIComponent(siteQuery.trim())}`,
        { cache: 'no-store' }
      );
      const j = await r.json();
      if (!r.ok || !j?.ok) throw new Error(j?.error?.message || '站内搜索失败');
      setVodList(j.data.list || []);
    } catch (e: any) {
      setErrorMsg(e?.message || '站内搜索失败');
    } finally {
      setLoadingVod(false);
    }
  };

  const handleSelectRootRepo = (repo: RepoItem) => {
    setActiveRootRepoId(repo.id);
    if (repo.children && repo.children.length > 0) {
      const loadedChild =
        repo.children.find((c) => c.enabled && c.enabled_count > 0) ||
        repo.children.find((c) => c.enabled && c.site_count > 0) ||
        repo.children[0];
      setActiveSubRepoId(loadedChild.id);
    } else {
      setActiveSubRepoId(repo.id);
    }
  };

  const handleExpandSubRepo = async (child: RepoItem) => {
    if (child.site_count > 0) {
      setActiveSubRepoId(child.id);
      return;
    }
    setExpandingId(child.id);
    try {
      const r = await fetch(`/api/tvbox/repos/${encodeURIComponent(child.id)}/expand`, { method: 'POST' });
      const j = await r.json();
      if (j?.ok) {
        setActiveSubRepoId(child.id);
        await loadReposAndPan();
      } else {
        setErrorMsg(j?.error?.message || '展开子仓失败');
      }
    } catch (e: any) {
      setErrorMsg(e?.message || '展开子仓失败');
    } finally {
      setExpandingId('');
    }
  };

  const activeRootRepo = repos.find((r) => r.id === activeRootRepoId);
  const currentFilters = activeTid && Array.isArray(filtersMap[activeTid]) ? filtersMap[activeTid] : [];

  const toPosterUrl = (raw?: string, title?: string) => {
    const trimmed = String(raw || '').trim();
    const norm = trimmed.startsWith('//') ? `https:${trimmed}` : trimmed;
    const t = String(title || '').trim();
    const titleParam = t ? `&title=${encodeURIComponent(t)}` : '';
    if (norm && /^https?:\/\//i.test(norm)) {
      return `/api/tvbox/img?url=${encodeURIComponent(norm)}${titleParam}`;
    }
    if (t) return `/api/tvbox/img?title=${encodeURIComponent(t)}`;
    return norm;
  };

  const openRank = useCallback(async () => {
    setRankOpen(true);
    try {
      const [r, sRes] = await Promise.all([
        fetch('/api/tvbox/lines/rank', { cache: 'no-store' }),
        fetch('/api/tvbox/sites?enabled=1', { cache: 'no-store' }),
      ]);
      const j = await r.json();
      setRankRows(Array.isArray(j?.data?.lines) ? j.data.lines : []);
      const sJson = await sRes.json().catch(() => null);
      const map: Record<string, string> = {};
      const siteList = sJson?.ok && Array.isArray(sJson.data) ? sJson.data : [];
      for (const it of siteList) {
        if (it?.key) map[String(it.key)] = String(it.name || it.key);
      }
      setRankNames(map);
    } catch {
      setRankRows([]);
    }
  }, []);

  const siteDisplayName = (key: string) =>
    rankNames[key] || sites.find((s) => s.key === key)?.name || key;

  const resetCooldown = async (site: string) => {
    if (!site) return;
    try {
      await fetch(
        '/api/tvbox/lines/cooldown/reset?site=' + encodeURIComponent(site),
        { method: 'POST' }
      );
      const res = await fetch('/api/tvbox/lines/rank', { cache: 'no-store' });
      const json = await res.json();
      if (json?.ok) setRankRows(json.data?.lines || []);
    } catch {
      // 忽略：下次打开弹窗会重新拉
    }
  };

  const openVod = (v: VodItem) => {
    router.push(
      `/play?source=${encodeURIComponent(`tvbox:${activeSiteKey}`)}&id=${encodeURIComponent(v.vod_id)}&title=${encodeURIComponent(v.vod_name)}`
    );
  };

  return (
    <PageLayout activePath='/sources'>
      <div className='px-4 sm:px-8 py-4 space-y-5 max-w-[1600px] mx-auto'>
        {/* 顶栏标题 & 多仓入口 */}
        <div className='flex flex-wrap items-center justify-between gap-3'>
          <div className='flex items-center gap-2.5'>
            <Compass className='w-6 h-6 text-green-500' />
            <h1 className='text-xl sm:text-2xl font-bold text-gray-900 dark:text-gray-100'>
              多仓片库
            </h1>
          </div>
          <div className='flex flex-wrap items-center gap-2'>
            {activeSiteKey && (
              <form onSubmit={handleSiteSearch} className='flex items-center gap-1.5'>
                <input
                  type='text'
                  value={siteQuery}
                  onChange={(e) => setSiteQuery(e.target.value)}
                  placeholder='搜当前线路...'
                  className='w-36 sm:w-48 px-3 py-1.5 text-xs rounded-full border border-gray-300 dark:border-gray-600 bg-white/80 dark:bg-gray-800/80'
                />
                <button
                  type='submit'
                  className='shrink-0 p-1.5 rounded-full bg-green-600 hover:bg-green-700 text-white'
                  title='搜索当前线路'
                >
                  <Search className='w-3.5 h-3.5' />
                </button>
              </form>
            )}
            <button
              type='button'
              onClick={async () => {
                if (typeof window !== 'undefined') {
                  window.localStorage.removeItem(SHELF_CACHE_KEY);
                }
                await loadReposAndPan(true);
                if (activeSiteKey) {
                  if (activeTid && !isSiteSearchMode) {
                    await loadCategory(activeTid, page, undefined, true);
                  } else {
                    await loadSiteHome(activeSiteKey, true);
                  }
                }
              }}
              className='inline-flex shrink-0 whitespace-nowrap items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-full bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-200'
              title='绕过缓存强制刷新'
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingRepos || loadingVod ? 'animate-spin' : ''}`} />
              刷新
            </button>
            <button
              type='button'
              onClick={openRank}
              className='inline-flex shrink-0 whitespace-nowrap items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-full bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-200'
              title='线路排行（服务端统计）'
            >
              <Activity className='w-3.5 h-3.5' />
              线路排行
            </button>
            <Link
              href='/admin'
              className='inline-flex shrink-0 whitespace-nowrap items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-full bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-200'
            >
              <Settings className='w-3.5 h-3.5' />
              管理仓库与源
            </Link>
          </div>
        </div>

        {/* 线路排行（服务端 line_stats 统计） */}
        {rankOpen && (
          <div
            className='fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4'
            onClick={() => setRankOpen(false)}
          >
            <div
              className='max-h-[70vh] w-full max-w-md space-y-3 overflow-auto rounded-2xl bg-white p-5 dark:bg-gray-900'
              onClick={(e) => e.stopPropagation()}
            >
              <div className='flex items-center justify-between'>
                <h3 className='text-base font-semibold text-gray-900 dark:text-gray-100'>
                  线路排行（服务端统计）
                </h3>
                <button
                  type='button'
                  onClick={() => setRankOpen(false)}
                  className='text-xs text-gray-500 hover:text-gray-700 dark:hover:text-gray-300'
                >
                  关闭
                </button>
              </div>
              <p className='text-[11px] text-gray-500 dark:text-gray-400'>
                成功率 45% · 取址速度 25% · 使用偏好 20% · 新鲜度 10%
              </p>
              {rankRows.length === 0 ? (
                <p className='text-sm text-gray-500 dark:text-gray-400'>
                  暂无统计，先去播几部片就会开始累计。
                </p>
              ) : (
                rankRows.slice(0, 15).map((r: any, i: number) => (
                  <div key={r?.site || i} className='flex items-center gap-2 text-xs'>
                    <span className='w-5 font-bold text-green-500'>{i + 1}</span>
                    <span className='flex-1 truncate text-gray-800 dark:text-gray-200'>
                      {siteDisplayName(String(r?.site || ''))}
                    </span>
                    <span className='text-gray-500 dark:text-gray-400'>
                      {Math.round(Number(r?.success_rate ?? 0) * 100)}% · {Number(r?.avg_ms ?? 0)}ms · 播
                      {Number(r?.plays ?? 0)} · {Number(r?.score ?? 0).toFixed(2)}
                    </span>
                    {r?.cooling ? (
                      <button
                        type='button'
                        onClick={() => resetCooldown(String(r?.site || ''))}
                        className='shrink-0 rounded border border-red-400/60 px-1.5 py-0.5 text-[10px] text-red-500 hover:bg-red-500/10'
                        title={'连续失败 ' + Number(r?.consec_fail ?? 0) + ' 次，已冷却'}
                      >
                        熔断 · 解除
                      </button>
                    ) : null}
                  </div>
                ))
              )}
              <div className='border-t border-gray-200 pt-2 dark:border-gray-700'>
                <Link
                  href='/admin/stats'
                  className='text-[11px] text-blue-500 hover:underline'
                >
                  查看完整数据面板（播放 / 详情 / 搜索 / 巡检）→
                </Link>
              </div>
            </div>
          </div>
        )}

        {/* 空壳状态引导 */}
        {!loadingRepos && repos.length === 0 && !hasQuark && (
          <div className='p-10 text-center rounded-2xl border border-dashed border-gray-300 dark:border-gray-700 bg-white/60 dark:bg-gray-900/40 space-y-4'>
            <FolderGit2 className='w-12 h-12 text-gray-400 mx-auto' />
            <div className='space-y-1'>
              <h2 className='text-lg font-semibold text-gray-800 dark:text-gray-100'>
                当前为空壳状态，尚未导入任何仓库或线路
              </h2>
              <p className='text-sm text-gray-500 dark:text-gray-400'>
                前往管理员设置的「TVBox 仓库与本地包」导入单仓、多仓或本地 .zip / .7z 资源包即可直接浏览与播放。
              </p>
            </div>
            <Link
              href='/admin'
              className='inline-flex items-center gap-2 px-5 py-2.5 rounded-full bg-green-600 hover:bg-green-700 text-white text-sm font-medium'
            >
              去导入 TVBox 源
            </Link>
          </div>
        )}

        {/* 主仓切换条 */}
        {repos.length > 0 && (
          <div className='space-y-2.5'>
            <div className='flex items-center gap-2 overflow-x-auto scrollbar-hide pb-1'>
              {repos.map((r) => (
                <button
                  key={r.id}
                  type='button'
                  onClick={() => handleSelectRootRepo(r)}
                  className={`flex-shrink-0 px-3.5 py-1.5 rounded-full text-xs font-medium transition-colors ${
                    activeRootRepoId === r.id
                      ? 'bg-green-600 text-white shadow-sm'
                      : 'bg-white/80 dark:bg-gray-800/80 text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700'
                  }`}
                >
                  {r.name}
                </button>
              ))}
              {hasQuark && (
                <button
                  type='button'
                  onClick={() => setActiveSiteKey('builtin_quark')}
                  className={`flex-shrink-0 px-3.5 py-1.5 rounded-full text-xs font-medium transition-colors ${
                    activeSiteKey === 'builtin_quark'
                      ? 'bg-blue-600 text-white shadow-sm'
                      : 'bg-blue-50 dark:bg-blue-900/30 text-blue-700 dark:text-blue-300'
                  }`}
                >
                  我的夸克网盘
                </button>
              )}
            </div>

            {/* 多仓子仓条 */}
            {activeRootRepo?.children && activeRootRepo.children.length > 0 && (
              <div className='flex items-center gap-1.5 overflow-x-auto scrollbar-hide pb-1'>
                {activeRootRepo.children.map((ch) => (
                  <button
                    key={ch.id}
                    type='button'
                    onClick={() => handleExpandSubRepo(ch)}
                    disabled={expandingId === ch.id}
                    className={`flex-shrink-0 px-3 py-1 rounded-lg text-xs border transition-colors ${
                      activeSubRepoId === ch.id
                        ? 'border-green-500 bg-green-50 dark:bg-green-900/30 text-green-700 dark:text-green-300 font-medium'
                        : 'border-gray-200 dark:border-gray-700 bg-white/60 dark:bg-gray-800/50 text-gray-600 dark:text-gray-300'
                    }`}
                  >
                    {expandingId === ch.id ? '加载中...' : ch.name}
                    {ch.site_count > 0 ? ` (${ch.enabled_count})` : ''}
                  </button>
                ))}
              </div>
            )}

            {/* 单仓内站点/线路切换条 */}
            {sites.length > 0 && (
              <div className='flex items-center gap-1.5 overflow-x-auto scrollbar-hide pb-1'>
                {sites.map((s) => (
                  <button
                    key={s.key}
                    type='button'
                    onClick={() => setActiveSiteKey(s.key)}
                    className={`flex-shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs transition-all ${
                      activeSiteKey === s.key
                        ? 'bg-gray-900 text-white dark:bg-white dark:text-gray-900 font-semibold shadow-sm'
                        : 'bg-white/70 dark:bg-gray-800/70 text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700'
                    }`}
                  >
                    <span>{s.name}</span>
                    <span className='px-1 py-0.2 rounded text-[10px] opacity-75 bg-black/10 dark:bg-white/10'>
                      {TYPE_LABEL[s.type] || s.type}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {/* 站点内原生分类条 */}
        {classes.length > 0 && (
          <div className='space-y-2'>
            <div className='flex items-center gap-2 overflow-x-auto scrollbar-hide pb-1 border-b border-gray-200/70 dark:border-gray-800'>
              <button
                type='button'
                onClick={() => loadSiteHome(activeSiteKey)}
                className={`flex-shrink-0 px-3 py-1.5 text-xs font-medium rounded-t-lg border-b-2 transition-colors ${
                  !activeTid && !isSiteSearchMode
                    ? 'border-green-500 text-green-600 dark:text-green-400'
                    : 'border-transparent text-gray-600 dark:text-gray-400'
                }`}
              >
                推荐首页
              </button>
              {classes.map((c) => (
                <button
                  key={c.type_id}
                  type='button'
                  onClick={() => loadCategory(c.type_id, 1, {})}
                  className={`flex-shrink-0 px-3 py-1.5 text-xs font-medium rounded-t-lg border-b-2 transition-colors ${
                    activeTid === c.type_id && !isSiteSearchMode
                      ? 'border-green-500 text-green-600 dark:text-green-400'
                      : 'border-transparent text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-200'
                  }`}
                >
                  {c.type_name}
                </button>
              ))}
            </div>

            {/* 站点原生动态筛选器 */}
            {currentFilters.length > 0 && (
              <div className='flex flex-wrap gap-2'>
                {currentFilters.map((f: any) => (
                  <select
                    key={f.key}
                    value={selectedFilters[f.key] || ''}
                    onChange={(e) => {
                      const next: Record<string, string> = { ...selectedFilters, [String(f.key)]: e.target.value };
                      if (!e.target.value) delete next[String(f.key)];
                      setSelectedFilters(next);
                      loadCategory(activeTid, 1, next);
                    }}
                    className='px-2.5 py-1 text-xs rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800'
                  >
                    <option value=''>{f.name}</option>
                    {(f.value || []).map((opt: any) => (
                      <option key={opt.v} value={opt.v}>{opt.n}</option>
                    ))}
                  </select>
                ))}
              </div>
            )}
          </div>
        )}

        {errorMsg && (
          <div className='p-3 rounded-xl bg-red-50 dark:bg-red-900/20 text-red-600 dark:text-red-300 text-xs break-words break-all'>
            {errorMsg}
          </div>
        )}

        {/* 海报网格 */}
        {loadingVod ? (
          <div className='flex items-center justify-center py-20 text-gray-500 gap-2 text-sm'>
            <Loader2 className='w-5 h-5 animate-spin text-green-500' />
            正在加载片单...
          </div>
        ) : vodList.length > 0 ? (
          <>
            <div className='grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 xl:grid-cols-7 gap-3 sm:gap-4'>
              {vodList.map((v, i) => (
                <button
                  key={`${v.vod_id}-${i}`}
                  type='button'
                  onClick={() => openVod(v)}
                  className='group text-left flex flex-col gap-1.5 focus:outline-none'
                >
                  <div className='relative aspect-[2/3] w-full rounded-xl overflow-hidden bg-gradient-to-br from-gray-200 to-gray-300 dark:from-gray-800 dark:to-gray-900 shadow-sm group-hover:shadow-md transition-all'>
                    {(v.vod_pic || v.vod_name) && !failedImgs[`${v.vod_id}-${i}`] ? (
                      <img
                        src={toPosterUrl(v.vod_pic, v.vod_name)}
                        alt={v.vod_name}
                        loading='lazy'
                        onError={() =>
                          setFailedImgs((prev) =>
                            prev[`${v.vod_id}-${i}`] ? prev : { ...prev, [`${v.vod_id}-${i}`]: true }
                          )
                        }
                        className='w-full h-full object-cover group-hover:scale-105 transition-transform duration-300'
                      />
                    ) : (
                      <div className='w-full h-full flex flex-col items-center justify-center gap-1 text-xs text-gray-500 dark:text-gray-400 px-2 text-center'>
                        <span className='line-clamp-3 font-medium'>{v.vod_name}</span>
                      </div>
                    )}
                    {v.vod_remarks && (
                      <span className='absolute bottom-1.5 right-1.5 px-1.5 py-0.5 text-[10px] font-medium rounded bg-black/70 text-white backdrop-blur-sm max-w-[85%] truncate'>
                        {v.vod_remarks}
                      </span>
                    )}
                  </div>
                  <div className='text-xs sm:text-sm font-medium text-gray-800 dark:text-gray-200 line-clamp-2 group-hover:text-green-600 dark:group-hover:text-green-400'>
                    {v.vod_name}
                  </div>
                </button>
              ))}
            </div>

            {activeTid && !isSiteSearchMode && (
              <div className='flex items-center justify-center gap-3 pt-4'>
                <button
                  type='button'
                  disabled={page <= 1}
                  onClick={() => loadCategory(activeTid, page - 1)}
                  className='inline-flex items-center gap-1 px-3 py-1.5 text-xs rounded-lg border border-gray-300 dark:border-gray-700 disabled:opacity-40'
                >
                  <ChevronLeft className='w-3.5 h-3.5' /> 上一页
                </button>
                <span className='text-xs text-gray-500'>
                  第 {page} 页 {pagecount > 1 ? `/ 共 ${pagecount} 页` : ''}
                </span>
                <button
                  type='button'
                  disabled={pagecount > 1 && page >= pagecount}
                  onClick={() => loadCategory(activeTid, page + 1)}
                  className='inline-flex items-center gap-1 px-3 py-1.5 text-xs rounded-lg border border-gray-300 dark:border-gray-700 disabled:opacity-40'
                >
                  下一页 <ChevronRight className='w-3.5 h-3.5' />
                </button>
              </div>
            )}
          </>
        ) : (
          activeSiteKey && (
            <div className='py-16 text-center text-sm text-gray-500'>
              该线路当前分类暂无片单，请切换其他分类或线路。
            </div>
          )
        )}
      </div>
    </PageLayout>
  );
}
