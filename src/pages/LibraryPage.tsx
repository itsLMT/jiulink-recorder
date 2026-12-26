/** 素材库：所有录制按时间倒序，带缩略图、时长、分辨率、声音标记与打开 / 定位 / 删除。 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { RecordingItem } from '../../shared/types';
import { api, errorMessage } from '../lib/api';
import Button from '../components/Button';
import { toast } from '../components/Toast';
import {
  ClockIcon,
  FailIcon,
  FolderIcon,
  MicIcon,
  MonitorIcon,
  PlayIcon,
  RecordIcon,
  RefreshIcon,
  RegionIcon,
  SearchIcon,
  SpeakerIcon,
  TrashIcon,
  WindowIcon,
} from '../lib/icons';
import { formatBytes, formatClock, formatDateTime, formatFps } from '../lib/format';

export interface LibraryPageProps {
  active: boolean;
  lastSaved: RecordingItem | null;
  onNavigate: (tab: 'record') => void;
}

export default function LibraryPage({ active, lastSaved, onNavigate }: LibraryPageProps) {
  const [items, setItems] = useState<RecordingItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [confirmItem, setConfirmItem] = useState<RecordingItem | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [highlightId, setHighlightId] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const reload = useCallback(async (): Promise<void> => {
    try {
      const list = await api.listRecordings();
      setItems(Array.isArray(list) ? list : []);
      setError(null);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    if (!active) return undefined;
    void reload();
    if (lastSaved?.id) {
      setHighlightId(lastSaved.id);
      const t = window.setTimeout(() => setHighlightId(null), 4500);
      return () => window.clearTimeout(t);
    }
    return undefined;
  }, [active, lastSaved, reload]);

  const totals = useMemo(
    () => ({
      count: items.length,
      size: items.reduce((sum, i) => sum + (i.size || 0), 0),
      duration: items.reduce((sum, i) => sum + (i.durationSec || 0), 0),
    }),
    [items],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter((i) => `${i.title} ${i.fileName} ${i.sourceName}`.toLowerCase().includes(q));
  }, [items, query]);

  const openItem = useCallback(async (item: RecordingItem) => {
    setBusyId(item.id);
    try {
      const r = await api.openRecording(item.id);
      if (typeof r === 'string' && r.trim()) toast(r, 'error');
    } catch (e) {
      toast(`打开失败：${errorMessage(e)}`, 'error');
    } finally {
      setBusyId(null);
    }
  }, []);

  const revealItem = useCallback(async (item: RecordingItem) => {
    try {
      const ok = await api.revealRecording(item.id);
      if (!ok) toast('文件与所在目录都已不存在', 'info');
    } catch (e) {
      toast(`打开文件夹失败：${errorMessage(e)}`, 'error');
    }
  }, []);

  const openSaveDir = useCallback(async () => {
    try {
      const r = await api.openSaveDir();
      if (typeof r === 'string' && r.trim()) toast(`打开目录失败：${r}`, 'error');
    } catch (e) {
      toast(`打开目录失败：${errorMessage(e)}`, 'error');
    }
  }, []);

  const handleDelete = useCallback(async () => {
    const item = confirmItem;
    if (!item) return;
    setBusyId(item.id);
    try {
      const r = await api.removeRecording(item.id, true);
      if (r.ok) {
        toast(r.fileTrashed ? '已移入回收站，记录已移除' : '记录已移除，文件保留在原处', r.fileTrashed ? 'success' : 'info');
        setConfirmItem(null);
        await reload();
      } else {
        toast(r.error ?? '删除失败', 'error');
      }
    } catch (e) {
      toast(`删除失败：${errorMessage(e)}`, 'error');
    } finally {
      setBusyId(null);
    }
  }, [confirmItem, reload]);

  return (
    <div className="page lib-page">
      <header className="page-head">
        <div className="page-head-text">
          <h1 className="page-title">素材库</h1>
          <p className="page-sub">所有录制都在这里，可打开、定位或清理</p>
        </div>
        <div className="page-actions">
          <span className="pill num">
            {totals.count} 个录制 · {formatBytes(totals.size)} · {formatClock(totals.duration * 1000)}
          </span>
          <Button size="sm" variant="ghost" icon={<FolderIcon size={14} />} onClick={() => void openSaveDir()}>
            打开保存目录
          </Button>
        </div>
      </header>

      <div className="lib-toolbar">
        <label className="rec-search lib-search">
          <SearchIcon size={14} />
          <input value={query} placeholder="搜索文件名 / 录制对象" spellCheck={false} onChange={(e) => setQuery(e.target.value)} />
        </label>
        <button
          type="button"
          className="lib-refresh"
          title="刷新素材库"
          onClick={() => {
            setRefreshing(true);
            void reload();
          }}
        >
          <RefreshIcon size={14} className={refreshing ? 'is-spin' : ''} />
          <span>刷新</span>
        </button>
      </div>

      <div className="page-scroll">
        {error ? (
          <div className="rec-error" role="alert">
            <FailIcon size={16} />
            <span>读取素材库失败：{error}</span>
            <Button size="sm" variant="subtle" onClick={() => void reload()}>
              重试
            </Button>
          </div>
        ) : null}

        {loading ? (
          <div className="lib-skeleton" aria-hidden="true">
            {[0, 1].map((i) => (
              <div key={i} className="lib-skeleton-row">
                <div className="sk-thumb" />
                <div className="lib-skeleton-lines">
                  <div className="sk-line" style={{ width: '42%' }} />
                  <div className="sk-line" style={{ width: '64%' }} />
                  <div className="sk-line" style={{ width: '32%' }} />
                </div>
              </div>
            ))}
          </div>
        ) : filtered.length === 0 ? (
          <div className="lib-empty">
            <span className="lib-empty-icon" aria-hidden="true">
              <RecordIcon size={28} />
            </span>
            <div className="lib-empty-title">{items.length === 0 ? '还没有录制' : '没有匹配的录制'}</div>
            <div className="lib-empty-text">
              {items.length === 0
                ? '去「录制」页选一个屏幕或窗口，开始第一条录屏；保存完成后会自动出现在这里。'
                : '换一个关键词试试，或者清空搜索框查看全部录制。'}
            </div>
            {items.length === 0 ? (
              <Button variant="primary" icon={<RecordIcon size={15} />} onClick={() => onNavigate('record')}>
                去录制
              </Button>
            ) : null}
          </div>
        ) : (
          <div className="lib-list">
            {filtered.map((item) => {
              const fresh = highlightId === item.id;
              return (
                <article key={item.id} className={`lib-card${fresh ? ' is-new' : ''}${item.fileExists ? '' : ' is-missing'}`}>
                  <div className="lib-thumb">
                    {item.thumb ? (
                      <img src={item.thumb} alt="" draggable={false} />
                    ) : (
                      <div className="lib-thumb-fallback">
                        <RecordIcon size={26} />
                        <span>暂无预览</span>
                      </div>
                    )}
                    <span className="lib-duration num">{formatClock(item.durationSec * 1000)}</span>
                    <span className="lib-format">{item.format.toUpperCase()}</span>
                  </div>

                  <div className="lib-info">
                    <div className="lib-title-row">
                      <h3 className="lib-title" title={item.fileName}>
                        {item.title}
                      </h3>
                      {fresh ? <span className="lib-new-tag">刚刚保存</span> : null}
                      {!item.fileExists ? <span className="lib-missing-tag">文件已移动或删除</span> : null}
                    </div>
                    <div className="lib-meta">
                      <span className="lib-meta-item num">
                        {item.width}×{item.height}
                      </span>
                      <span className="lib-meta-dot" />
                      <span className="lib-meta-item num">{formatFps(item.fps)}</span>
                      <span className="lib-meta-dot" />
                      <span className="lib-meta-item num">{formatBytes(item.size)}</span>
                      <span className="lib-meta-dot" />
                      <span className="lib-meta-item num">{formatDateTime(item.createdAt)}</span>
                    </div>
                    <div className="lib-tags">
                      <span className="lib-tag">
                        {item.sourceType === 'window' ? <WindowIcon size={12} /> : item.sourceType === 'region' ? <RegionIcon size={12} /> : <MonitorIcon size={12} />}
                        {item.sourceType === 'window' ? '窗口' : item.sourceType === 'region' ? '区域' : '屏幕'} · {item.sourceName}
                      </span>
                      {item.systemAudio ? (
                        <span className="lib-tag is-ok">
                          <SpeakerIcon size={12} />
                          系统声音
                        </span>
                      ) : null}
                      {item.mic ? (
                        <span className="lib-tag is-ok">
                          <MicIcon size={12} />
                          麦克风
                        </span>
                      ) : null}
                      {!item.systemAudio && !item.mic ? <span className="lib-tag is-mute">静音</span> : null}
                    </div>
                    <div className="lib-path num" title={item.filePath}>
                      {item.filePath}
                    </div>
                  </div>

                  <div className="lib-actions">
                    <Button
                      variant="primary"
                      size="sm"
                      icon={<PlayIcon size={12} />}
                      disabled={!item.fileExists || busyId === item.id}
                      title={item.fileExists ? '用系统默认播放器打开' : '文件已不在原位置'}
                      onClick={() => void openItem(item)}
                    >
                      打开
                    </Button>
                    <Button variant="subtle" size="sm" icon={<FolderIcon size={13} />} onClick={() => void revealItem(item)}>
                      所在文件夹
                    </Button>
                    <button type="button" className="lib-del" title="删除录制" onClick={() => setConfirmItem(item)}>
                      <TrashIcon size={13} />
                      <span>删除</span>
                    </button>
                  </div>

                  <span className="lib-clock-icon" aria-hidden="true">
                    <ClockIcon size={12} />
                  </span>
                </article>
              );
            })}
          </div>
        )}
      </div>

      {confirmItem ? (
        <div className="modal-mask" role="dialog" aria-modal="true" aria-label="删除录制">
          <div className="modal">
            <div className="modal-icon">
              <TrashIcon size={20} />
            </div>
            <h3 className="modal-title">删除这段录制？</h3>
            <p className="modal-text">
              <b className="num">{confirmItem.fileName}</b>
              <br />
              文件会移入系统回收站，素材库里的这条记录也会一起移除。
            </p>
            <div className="modal-actions">
              <Button variant="ghost" size="sm" disabled={busyId !== null} onClick={() => setConfirmItem(null)}>
                取消
              </Button>
              <Button variant="danger" size="sm" loading={busyId === confirmItem.id} onClick={() => void handleDelete()}>
                移入回收站
              </Button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
