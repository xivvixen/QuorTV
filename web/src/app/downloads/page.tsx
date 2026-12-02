/* eslint-disable @next/next/no-img-element */
'use client';

import { Download, Loader2, Monitor, Package, RefreshCw, Smartphone } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';

import PageLayout from '@/components/PageLayout';

interface DownloadArtifact {
  filename: string;
  platform: string;
  arch: string;
  note: string;
  order: number;
  size: number;
  mtime: string;
  url: string;
}

function formatSize(bytes: number): string {
  if (!bytes || bytes <= 0) return '-';
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${Math.round(bytes / 1024)} KB`;
}

function formatDate(iso: string): string {
  if (!iso) return '';
  try {
    const d = new Date(iso);
    return d.toLocaleString('zh-CN', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

export default function DownloadsPage() {
  const [items, setItems] = useState<DownloadArtifact[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const r = await fetch('/api/downloads', { cache: 'no-store' });
      if (!r.ok) throw new Error('请先登录后查看客户端下载');
      const j = await r.json();
      if (!j?.ok || !Array.isArray(j.data)) {
        throw new Error(j?.error || '读取客户端列表失败');
      }
      setItems(j.data);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : '加载失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const isMobileItem = (name: string) =>
    /android|ios|tv/i.test(name);

  return (
    <PageLayout activePath='/downloads'>
      <div className='max-w-5xl mx-auto px-4 sm:px-8 py-6 space-y-6'>
        <div className='flex flex-wrap items-center justify-between gap-3'>
          <div className='flex items-center gap-3'>
            <div className='w-10 h-10 rounded-xl bg-green-500/15 text-green-600 dark:text-green-400 flex items-center justify-center'>
              <Package className='w-5 h-5' />
            </div>
            <div>
              <h1 className='text-xl sm:text-2xl font-bold text-gray-900 dark:text-gray-100'>
                全平台客户端下载
              </h1>
              <p className='text-xs text-gray-500 dark:text-gray-400 mt-0.5'>
                安装后在客户端登录页填写当前服务器地址即可使用
              </p>
            </div>
          </div>

          <button
            type='button'
            onClick={load}
            disabled={loading}
            className='inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-200 disabled:opacity-50'
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            刷新列表
          </button>
        </div>

        {error && (
          <div className='p-4 rounded-xl bg-red-50 dark:bg-red-900/20 text-red-600 dark:text-red-300 text-sm'>
            {error}
          </div>
        )}

        {loading ? (
          <div className='flex items-center justify-center py-20 text-gray-500 gap-2 text-sm'>
            <Loader2 className='w-5 h-5 animate-spin text-green-500' />
            正在读取客户端安装包...
          </div>
        ) : items.length === 0 ? (
          <div className='p-10 text-center rounded-2xl border border-dashed border-gray-300 dark:border-gray-700 bg-white/60 dark:bg-gray-900/40 space-y-2'>
            <p className='text-base font-medium text-gray-800 dark:text-gray-200'>
              服务器尚未放置客户端安装包
            </p>
            <p className='text-xs text-gray-500 dark:text-gray-400'>
              管理员将安装包放入 dist/ 目录或前往 GitHub Releases 下载即可在此展示。
            </p>
          </div>
        ) : (
          <div className='grid grid-cols-1 md:grid-cols-2 gap-4'>
            {items.map((item) => (
              <div
                key={item.filename}
                className='rounded-2xl border border-gray-200 dark:border-gray-800 bg-white/85 dark:bg-gray-900/75 p-4 flex flex-col justify-between gap-3 shadow-sm'
              >
                <div className='space-y-2'>
                  <div className='flex items-start justify-between gap-3'>
                    <div className='flex items-center gap-2.5 min-w-0'>
                      <div className='w-9 h-9 rounded-lg bg-green-50 dark:bg-green-900/25 text-green-600 dark:text-green-400 flex items-center justify-center shrink-0'>
                        {isMobileItem(item.filename) ? (
                          <Smartphone className='w-4 h-4' />
                        ) : (
                          <Monitor className='w-4 h-4' />
                        )}
                      </div>
                      <div className='min-w-0'>
                        <h2 className='text-sm font-semibold text-gray-900 dark:text-gray-100 truncate'>
                          {item.platform}
                        </h2>
                        <div className='text-[11px] text-gray-500 dark:text-gray-400 truncate'>
                          {item.arch} · {formatSize(item.size)} · {formatDate(item.mtime)}
                        </div>
                      </div>
                    </div>
                  </div>
                  {item.note && (
                    <p className='text-xs text-gray-600 dark:text-gray-400 leading-relaxed'>
                      {item.note}
                    </p>
                  )}
                </div>

                <div className='flex items-center justify-between pt-2 border-t border-gray-100 dark:border-gray-800'>
                  <span className='text-[11px] font-mono text-gray-400 dark:text-gray-500 truncate mr-2'>
                    {item.filename}
                  </span>
                  <a
                    href={item.url}
                    download={item.filename}
                    className='inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-medium bg-green-600 hover:bg-green-700 text-white shrink-0 transition-colors'
                  >
                    <Download className='w-3.5 h-3.5' />
                    下载
                  </a>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </PageLayout>
  );
}
