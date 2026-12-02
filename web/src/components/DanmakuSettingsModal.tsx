'use client';

import { Check, Loader2, Search, X } from 'lucide-react';
import { useState } from 'react';

import {
  DanmakuSettings,
  DEFAULT_DANMAKU_SETTINGS,
} from './DanmakuOverlay';

export interface DanmakuCandidate {
  provider: string;
  display?: string;
  mediaId: string;
  title: string;
  year?: number | null;
  matchScore?: number;
}

const SOURCE_LABELS: Array<{ key: string; label: string }> = [
  { key: 'bilibili', label: '哔哩哔哩' },
  { key: 'tencent', label: '腾讯视频' },
  { key: 'iqiyi', label: '爱奇艺' },
  { key: 'youku', label: '优酷' },
  { key: 'mgtv', label: '芒果TV' },
  { key: 'letv', label: '乐视视频' },
];

interface Props {
  open: boolean;
  onClose: () => void;
  settings: DanmakuSettings;
  onSettingsChange: (next: DanmakuSettings) => void;
  currentProvider: string;
  currentMediaTitle: string;
  commentCount: number;
  candidates: DanmakuCandidate[];
  defaultKeyword: string;
  onPickCandidate: (cand: DanmakuCandidate) => Promise<void>;
  onSearchKeyword: (keyword: string) => Promise<DanmakuCandidate[]>;
}

export default function DanmakuSettingsModal({
  open,
  onClose,
  settings,
  onSettingsChange,
  currentProvider,
  currentMediaTitle,
  commentCount,
  candidates,
  defaultKeyword,
  onPickCandidate,
  onSearchKeyword,
}: Props) {
  const [kw, setKw] = useState(defaultKeyword);
  const [searching, setSearching] = useState(false);
  const [pickingId, setPickingId] = useState('');
  const [customCandidates, setCustomCandidates] = useState<DanmakuCandidate[] | null>(null);

  if (!open) return null;

  const shownCandidates = customCandidates ?? candidates;

  const toggleSource = (key: string) => {
    const cur = settings.enabledSources || [];
    const exists = cur.includes(key);
    const next = exists ? cur.filter((k) => k !== key) : [...cur, key];
    if (next.length === 0) return;
    onSettingsChange({ ...settings, enabledSources: next });
  };

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    const q = kw.trim();
    if (!q) return;
    setSearching(true);
    try {
      const list = await onSearchKeyword(q);
      setCustomCandidates(list);
    } finally {
      setSearching(false);
    }
  };

  const handlePick = async (c: DanmakuCandidate) => {
    setPickingId(`${c.provider}:${c.mediaId}`);
    try {
      await onPickCandidate(c);
    } finally {
      setPickingId('');
    }
  };

  const chipBtn = (active: boolean) =>
    `px-2.5 py-1 rounded-lg text-xs border transition-colors ${
      active
        ? 'bg-green-600 text-white border-green-600'
        : 'bg-gray-100 dark:bg-gray-800 text-gray-700 dark:text-gray-300 border-gray-200 dark:border-gray-700 hover:bg-gray-200 dark:hover:bg-gray-700'
    }`;

  return (
    <div
      className='fixed inset-0 z-[1000] flex items-center justify-center bg-black/60 backdrop-blur-sm p-4'
      onClick={onClose}
    >
      <div
        className='w-full max-w-3xl max-h-[85vh] overflow-y-auto rounded-2xl bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-800 shadow-2xl p-5 space-y-5'
        onClick={(e) => e.stopPropagation()}
      >
        <div className='flex items-center justify-between'>
          <div>
            <h3 className='text-base font-bold text-gray-900 dark:text-gray-100'>
              弹幕来源与显示设置
            </h3>
            <p className='text-xs text-gray-500 dark:text-gray-400 mt-0.5'>
              当前命中：{currentProvider || '-'} · {currentMediaTitle || '未匹配'}（{commentCount} 条）
            </p>
          </div>
          <button
            type='button'
            onClick={onClose}
            className='p-1.5 rounded-full hover:bg-gray-100 dark:hover:bg-gray-800 text-gray-500'
          >
            <X className='w-4 h-4' />
          </button>
        </div>

        <div className='grid grid-cols-1 md:grid-cols-2 gap-6'>
          {/* 左列：6 平台开关 + 候选切换 */}
          <div className='space-y-4'>
            <div className='space-y-2'>
              <div className='text-xs font-semibold text-gray-700 dark:text-gray-300'>
                启用弹幕平台（自动匹配范围）
              </div>
              <div className='flex flex-wrap gap-1.5'>
                {SOURCE_LABELS.map((s) => {
                  const active = (settings.enabledSources || []).includes(s.key);
                  return (
                    <button
                      key={s.key}
                      type='button'
                      onClick={() => toggleSource(s.key)}
                      className={chipBtn(active)}
                    >
                      {active ? '✓ ' : ''}
                      {s.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <form onSubmit={handleSearch} className='flex gap-2'>
              <input
                type='text'
                value={kw}
                onChange={(e) => setKw(e.target.value)}
                placeholder='输入片名手动重搜弹幕...'
                className='flex-1 px-3 py-1.5 text-xs rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100'
              />
              <button
                type='submit'
                disabled={searching}
                className='inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-medium bg-green-600 hover:bg-green-700 text-white disabled:opacity-50'
              >
                {searching ? <Loader2 className='w-3.5 h-3.5 animate-spin' /> : <Search className='w-3.5 h-3.5' />}
                搜索
              </button>
            </form>

            <div className='space-y-1.5 max-h-60 overflow-y-auto pr-1'>
              <div className='text-xs font-semibold text-gray-700 dark:text-gray-300'>
                候选节目（点击切换）
              </div>
              {shownCandidates.length === 0 ? (
                <div className='text-xs text-gray-400 py-4 text-center'>
                  暂无候选，请尝试更换关键词搜索
                </div>
              ) : (
                shownCandidates.map((c, idx) => {
                  const key = `${c.provider}:${c.mediaId}`;
                  const isCurrent =
                    c.provider === currentProvider && c.title === currentMediaTitle;
                  return (
                    <button
                      key={`${key}-${idx}`}
                      type='button'
                      onClick={() => handlePick(c)}
                      disabled={pickingId === key}
                      className={`w-full text-left px-3 py-2 rounded-lg text-xs border flex items-center justify-between gap-2 transition-colors ${
                        isCurrent
                          ? 'border-green-500 bg-green-50 dark:bg-green-900/25 text-green-700 dark:text-green-300'
                          : 'border-gray-200 dark:border-gray-800 hover:bg-gray-50 dark:hover:bg-gray-800/80 text-gray-700 dark:text-gray-200'
                      }`}
                    >
                      <div className='min-w-0 flex-1'>
                        <div className='font-medium truncate'>{c.title}</div>
                        <div className='text-[10px] text-gray-400'>
                          {c.display || c.provider}
                          {c.year ? ` · ${c.year}` : ''}
                        </div>
                      </div>
                      {pickingId === key ? (
                        <Loader2 className='w-3.5 h-3.5 animate-spin shrink-0' />
                      ) : isCurrent ? (
                        <Check className='w-3.5 h-3.5 text-green-500 shrink-0' />
                      ) : null}
                    </button>
                  );
                })
              )}
            </div>
          </div>

          {/* 右列：6 项视觉参数 */}
          <div className='space-y-3.5'>
            <div className='space-y-1.5'>
              <div className='text-xs font-semibold text-gray-700 dark:text-gray-300'>显示区域</div>
              <div className='flex flex-wrap gap-1.5'>
                {[
                  { v: 0.33, l: '1/3 屏' },
                  { v: 0.5, l: '半屏' },
                  { v: 1.0, l: '全屏' },
                ].map((o) => (
                  <button
                    key={o.v}
                    type='button'
                    onClick={() => onSettingsChange({ ...settings, area: o.v })}
                    className={chipBtn(Math.abs(settings.area - o.v) < 0.05)}
                  >
                    {o.l}
                  </button>
                ))}
              </div>
            </div>

            <div className='space-y-1.5'>
              <div className='text-xs font-semibold text-gray-700 dark:text-gray-300'>不透明度</div>
              <div className='flex flex-wrap gap-1.5'>
                {[0.4, 0.55, 0.7, 0.85, 1.0].map((v) => (
                  <button
                    key={v}
                    type='button'
                    onClick={() => onSettingsChange({ ...settings, opacity: v })}
                    className={chipBtn(Math.abs(settings.opacity - v) < 0.03)}
                  >
                    {Math.round(v * 100)}%
                  </button>
                ))}
              </div>
            </div>

            <div className='space-y-1.5'>
              <div className='text-xs font-semibold text-gray-700 dark:text-gray-300'>滚动速度</div>
              <div className='flex flex-wrap gap-1.5'>
                {[0.5, 0.75, 1.0, 1.5, 2.0].map((v) => (
                  <button
                    key={v}
                    type='button'
                    onClick={() => onSettingsChange({ ...settings, speed: v })}
                    className={chipBtn(Math.abs(settings.speed - v) < 0.03)}
                  >
                    {v}×
                  </button>
                ))}
              </div>
            </div>

            <div className='space-y-1.5'>
              <div className='text-xs font-semibold text-gray-700 dark:text-gray-300'>字号大小</div>
              <div className='flex flex-wrap gap-1.5'>
                {[0.7, 0.85, 1.0, 1.2, 1.4].map((v) => (
                  <button
                    key={v}
                    type='button'
                    onClick={() => onSettingsChange({ ...settings, fontSize: v })}
                    className={chipBtn(Math.abs(settings.fontSize - v) < 0.03)}
                  >
                    {v}×
                  </button>
                ))}
              </div>
            </div>

            <div className='space-y-1.5'>
              <div className='text-xs font-semibold text-gray-700 dark:text-gray-300'>显示密度</div>
              <div className='flex flex-wrap gap-1.5'>
                {[0.25, 0.5, 0.75, 1.0].map((v) => (
                  <button
                    key={v}
                    type='button'
                    onClick={() => onSettingsChange({ ...settings, density: v })}
                    className={chipBtn(Math.abs(settings.density - v) < 0.03)}
                  >
                    {Math.round(v * 100)}%
                  </button>
                ))}
              </div>
            </div>

            <div className='flex items-center justify-between pt-1'>
              <span className='text-xs font-semibold text-gray-700 dark:text-gray-300'>防重叠轨道</span>
              <button
                type='button'
                onClick={() =>
                  onSettingsChange({ ...settings, preventOverlap: !settings.preventOverlap })
                }
                className={chipBtn(settings.preventOverlap)}
              >
                {settings.preventOverlap ? '已开启' : '已关闭'}
              </button>
            </div>

            <div className='pt-2 border-t border-gray-100 dark:border-gray-800 flex justify-end'>
              <button
                type='button'
                onClick={() => onSettingsChange(DEFAULT_DANMAKU_SETTINGS)}
                className='text-xs text-gray-500 hover:text-gray-700 dark:hover:text-gray-300'
              >
                恢复默认样式
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
